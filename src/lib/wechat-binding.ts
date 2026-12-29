/**
 * 微信绑定公共逻辑
 *
 * 供以下两个入口复用：
 * - /api/auth/wechat/bind（官网自身绑定，基于 __Host-wechat_bind_token Cookie）
 * - /api/v1/internal/wechat/exchange（子站跨域兑换，基于 wechat_exchange_token）
 *
 * 统一处理：短信验证码校验、账户冲突解决、用户创建/更新、双 Token 签发。
 * 签发默认走内部 HS256 双 Token；调用方传入 oauth 参数时改走 RS256 OAuth 口径
 * （见 issueOAuthTokens，当前由小程序登录使用）。
 */
import { prisma } from "@/lib/prisma";
import { WECHAT_PLACEHOLDER_PHONE_PREFIX } from "@/types/auth";
import {
  signUserToken,
  signRefreshToken,
  signOAuthAccessToken,
  type WechatBindPayload,
  type WechatExchangePayload,
} from "@/lib/jwt";
import { saveRefreshToken, extractDeviceInfo } from "@/lib/auth-security";
import {
  enqueueBackchannelLogoutNotifications,
  scheduleBackchannelRedelivery,
} from "@/lib/backchannel-logout";
import { checkUserStatus } from "@/lib/auth";
import { prepareAvatarReplacement } from "@/lib/avatar-assets";
import { resolveSsoAvatar } from "@/lib/default-avatar";
import {
  discardMirroredAvatar,
  isSocialAvatarUrl,
  mirrorSocialAvatarForLogin,
} from "@/lib/social-avatar";
import { hashPassword, generateSecurePassword } from "@/lib/password";
import { verifySmsCodeWithLimit, SMS_CODE_MAX_ATTEMPTS } from "@/lib/sms";
import { logAuthEvent } from "@/lib/auth-logger";
import { getClientIP } from "@/lib/client-ip";
import { resolveMiniprogramCredentials } from "@/lib/miniprogram-clients";
import { apiConsole } from "@/lib/logger";
import { scheduleSsoEvent } from "@/lib/sso-audit";
import { defaultNicknameForPhone, sanitizeProviderNickname } from "@/lib/nickname-policy";
import { auditNicknameBlocked } from "@/lib/nickname-audit";
import type { NextRequest } from "next/server";

/**
 * OAuth 签发参数：传入时绑定成功后按 OAuth 口径签发
 * （RS256 Access Token，type=access_token，audience=clientId，子站可经 JWKS 验签；
 * 同时创建 OAuthSession，sid 入 token。撤销会话后的生效范围：主站
 * verifyOAuthAccessToken/introspect 立即失效；子站 JWKS 本地验签不感知撤销，
 * 依赖短 TTL 兜底——生产环境建议将 accessTokenTtlSeconds 设为 900）。
 * 不传时保持内部 HS256 双 Token 行为（网页绑定等既有路径不受影响）。
 */
export interface WechatOAuthIssueOptions {
  /** OAuth client_id（须已存在且 isActive，由调用方校验） */
  clientId: string;
  /** 空格分隔的 scope 串 */
  scope: string;
  /** Access Token 有效期（秒），取自 OAuthClient.accessTokenTtlSeconds */
  accessTokenTtlSeconds: number;
}

export interface WechatBindingInput {
  phone: string;
  /** 短信验证码（短信通道必填；微信手机号快速验证通道免验证码） */
  code?: string;
  /**
   * 微信手机号快速验证组件（getPhoneNumber）换得的真实手机号。
   * 提供时视为微信已证明手机号归属，跳过短信验证码校验；
   * 必须与 phone 字段一致（调用方负责把两者设为同一值）。
   */
  wxVerifiedPhone?: string;
  password?: string;
  allowAutoPassword: boolean;
  wechatInfo: WechatBindPayload | WechatExchangePayload;
  request: NextRequest;
  /** 外部身份 provider 标识（默认 wechat_open；小程序登录传 wechat_miniprogram） */
  provider?: string;
  /** 昵称风控拦截审计来源（默认按 provider 推断） */
  nicknameSource?: "wechat_bind" | "wechat_exchange";
  /** OAuth 签发参数：传入时走 RS256 OAuth 口径签发（见 WechatOAuthIssueOptions） */
  oauth?: WechatOAuthIssueOptions;
}

export interface WechatBindingResult {
  user: {
    id: string;
    phone: string;
    nickname: string | null;
    avatar: string | null;
  };
  accessToken: string;
  refreshToken: string;
  /** OAuth 签发路径的 access token 有效期（秒）；内部 HS256 路径为 undefined */
  expiresIn?: number;
  passwordGenerated: boolean;
  message: string;
}

/**
 * 校验短信验证码并标记为已使用。
 *
 * @param ip 请求来源 IP：SMS_VERIFY_IP_BIND=true 时与发码记录 IP 比对
 *   （与 register/login/reset/phone-rebind 的 IP 绑定口径一致，核销前校验，失败不烧码）
 */
async function verifyAndConsumeSmsCode(phone: string, code: string, ip: string) {
  // 同时接受两种验证码类型：register（官网扫码绑定页复用注册通道发码，历史行为不变）与
  // bind（小程序「关联官网账户」通道，POST /api/auth/send-code type=bind）。
  // 取最新一条未使用记录；验证码哈希含 type（HMAC(phone:code:type)），
  // 校验时必须使用记录自身的 type，不能用固定值。
  // attempts 上限兜底：达到 SMS_CODE_MAX_ATTEMPTS 的码视同无效（正常已被作废标记 used）。
  // 绑定路径刻意不做手机号级锁定（避免零门槛锁号 DoS），单码作废是唯一的验证码防爆破防线。
  const smsCode = await prisma.smsCode.findFirst({
    where: {
      phone,
      type: { in: ["register", "bind"] },
      used: false,
      attempts: { lt: SMS_CODE_MAX_ATTEMPTS },
      expiresAt: { gte: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });

  if (!smsCode) {
    return { valid: false as const, error: "验证码错误或已过期" };
  }

  // IP 绑定校验（核销之前执行，失败不烧码）：验证码使用 IP 需与发送 IP 一致（可配置）
  if (process.env.SMS_VERIFY_IP_BIND === "true" && smsCode.ipAddress && ip !== smsCode.ipAddress) {
    apiConsole.warn("[WechatBind] 验证码 IP 不匹配，拒绝核销");
    return { valid: false as const, error: "验证环境异常，请重新获取验证码" };
  }

  if (!(await verifySmsCodeWithLimit(phone, code, smsCode.type, smsCode.id))) {
    return { valid: false as const, error: "验证码错误或已过期" };
  }

  // 原子核销验证码（updateMany + used:false 防止并发重用）
  const consumeResult = await prisma.smsCode.updateMany({
    where: { id: smsCode.id, used: false, expiresAt: { gte: new Date() } },
    data: { used: true },
  });
  if (consumeResult.count === 0) {
    return { valid: false as const, error: "验证码已过期或已被使用" };
  }

  return { valid: true as const };
}

// 与 /api/oauth/token 的 MAX_OAUTH_SESSIONS_PER_CLIENT 口径一致
const MAX_OAUTH_SESSIONS_PER_CLIENT = 10;

function mergeWechatUnionId(
  existing: string | null | undefined,
  incoming: string | undefined
): { value: string | null; conflict: boolean } {
  if (!incoming) return { value: existing ?? null, conflict: false };
  if (!existing) return { value: incoming, conflict: false };
  if (existing === incoming) return { value: existing, conflict: false };
  return { value: existing, conflict: true };
}

/**
 * OAuth 口径签发双 Token（供小程序登录等无授权码场景复用）。
 * 模式与 /api/oauth/token 的 authorization_code 签发段一致：
 * 创建 OAuthSession（同一 user+client 活跃会话达上限时撤销最旧）→
 * RS256 Access Token（携带 sid claim）→ Refresh Token（携带 client_id/scope/sid）→
 * 按 client 维度落库 Refresh Token。
 *
 * 与授权码流程的差异：无 authorizationCodeId 关联（非授权码换发），无 DPoP 绑定。
 * Refresh Token 与 OAuthSession 的 expiresAt 沿用 30 天硬上限。
 *
 * 撤销语义：revoke OAuthSession 后主站 verifyOAuthAccessToken/introspect 按 sid 查库
 * 立即失效；子站 JWKS 本地验签不感知撤销，依赖短 TTL
 * （生产环境建议 accessTokenTtlSeconds=900）兜底。
 */
export async function issueOAuthTokens(
  user: { id: string; phone: string },
  oauth: WechatOAuthIssueOptions,
  request: NextRequest
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const { clientId, scope, accessTokenTtlSeconds } = oauth;
  const refreshExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  // 限制同一 user+client 的活跃 session 数：达到上限时撤销最旧的会话
  const activeSessions = await prisma.oAuthSession.findMany({
    where: { userId: user.id, clientId, revokedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, sessionId: true },
  });
  if (activeSessions.length >= MAX_OAUTH_SESSIONS_PER_CLIENT) {
    const sessionsToRevoke = activeSessions.slice(
      0,
      activeSessions.length - MAX_OAUTH_SESSIONS_PER_CLIENT + 1
    );
    await prisma.oAuthSession.updateMany({
      where: { id: { in: sessionsToRevoke.map((s) => s.id) } },
      data: { revokedAt: new Date() },
    });

    // 设备数超限淘汰：逐 sid 通知 RP 清理被淘汰设备的本地会话。
    const client = await prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { backchannelLogoutUri: true },
    });
    if (client?.backchannelLogoutUri) {
      await enqueueBackchannelLogoutNotifications(
        sessionsToRevoke.map((s) => ({
          userId: user.id,
          clientId,
          sid: s.sessionId,
          logoutUri: client.backchannelLogoutUri,
        })),
        { perSession: true }
      );
      scheduleBackchannelRedelivery();
    }
  }
  const sessionId = crypto.randomUUID();
  const authTime = Math.floor(Date.now() / 1000);
  await prisma.oAuthSession.create({
    data: {
      userId: user.id,
      clientId,
      sessionId,
      scopes: scope.split(" ").filter(Boolean),
      expiresAt: refreshExpiresAt,
    },
  });

  const accessToken = await signOAuthAccessToken({
    id: user.id,
    phone: user.phone,
    clientId,
    scope,
    expiresIn: `${accessTokenTtlSeconds}s`,
    sid: sessionId,
    authTime,
  });
  const refreshToken = await signRefreshToken({
    id: user.id,
    clientId,
    scope,
    sid: sessionId,
    authTime,
  });
  await saveRefreshToken(
    user.id,
    refreshToken,
    refreshExpiresAt,
    extractDeviceInfo(request),
    clientId,
    sessionId
  );
  scheduleSsoEvent({
    event: "token",
    userId: user.id,
    clientId,
    ip: getClientIP(request),
    success: true,
    detail: { grant_type: "miniprogram_direct", scope },
  });

  return { accessToken, refreshToken, expiresIn: accessTokenTtlSeconds };
}

/**
 * 处理微信绑定/注册的核心逻辑。
 * 返回用户对象与登录凭证，调用方负责设置 Cookie 和响应格式。
 */
export async function resolveWechatBinding(
  input: WechatBindingInput
): Promise<
  { success: true; data: WechatBindingResult } | { success: false; code: string; message: string }
> {
  const { phone, code, allowAutoPassword, wechatInfo, request, wxVerifiedPhone } = input;
  let { password } = input;
  const provider = input.provider || "wechat_open";
  const identityNamespace =
    provider === "wechat_miniprogram"
      ? (wechatInfo.type === "wechat_bind" ? wechatInfo.mpClientId?.trim() : "") || ""
      : "";
  if (provider === "wechat_miniprogram" && !identityNamespace) {
    return { success: false, code: "INVALID_PARAMS", message: "缺少小程序身份命名空间" };
  }
  // 仅微信开放平台/服务号写 User.wechatOpenId 旧列（该列语义即开放平台/服务号 openid）；
  // 小程序/抖音等其他平台 openid 仅写入 ExternalIdentity，不得污染旧列。
  // wechatUnionId 同理仅接受微信系 UnionID：抖音 unionid 是抖音主体内标识，不得混入。
  const isWechatProvider = provider.startsWith("wechat_");
  const writesLegacyWechatColumn = provider === "wechat_open" || provider === "wechat_mp";

  // 第三方昵称合规兜底：命中违规/不可用字符时置空，写入侧回退默认昵称，
  // 不阻断绑定/登录；命中事件在用户落库后写审计。
  const providerNicknameResult = sanitizeProviderNickname(wechatInfo.nickname);
  const providerNickname = providerNicknameResult.nickname;
  const fallbackNickname = defaultNicknameForPhone(phone);

  // 0. 绑定冲突预检（核销验证码之前）：该微信身份已绑定其他真实账户时提前返回，
  //    避免用户烧掉验证码后才收到 WECHAT_ALREADY_BOUND。调用方持有微信授权凭证
  //   （bindToken/exchange token），暴露"自己的微信是否已绑定"不构成枚举。
  //    事务内的同名检查仍是并发下的权威判定，此处仅为体验优化。
  // 预检时顺带记录"绑定后最终会保留的头像"：用于判断是否需要镜像社交头像。
  // 社交头像为第三方热链（CSP 拦截/会过期），绑定成功后转存自有存储。
  let mirrorTargetAvatar: string | null = null;
  {
    const phoneOwner = await prisma.user.findUnique({
      where: { phone },
      select: { id: true, avatar: true },
    });
    const oldWechatUser = await prisma.user.findFirst({
      where:
        wechatInfo.unionid && isWechatProvider
          ? { OR: [{ wechatUnionId: wechatInfo.unionid }, { wechatOpenId: wechatInfo.openid }] }
          : { wechatOpenId: wechatInfo.openid },
      select: { id: true, phone: true, avatar: true },
    });
    mirrorTargetAvatar = phoneOwner?.avatar ?? oldWechatUser?.avatar ?? null;
    if (
      oldWechatUser &&
      !oldWechatUser.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX) &&
      (!phoneOwner || phoneOwner.id !== oldWechatUser.id)
    ) {
      return {
        success: false,
        code: "WECHAT_ALREADY_BOUND",
        message: "该微信已绑定其他账号，请直接用微信登录，或联系客服处理",
      };
    }
    const existingIdentity = await prisma.externalIdentity.findUnique({
      where: {
        provider_identityNamespace_subjectId: {
          provider,
          identityNamespace,
          subjectId: wechatInfo.openid,
        },
      },
      select: { userId: true },
    });
    if (existingIdentity && (!phoneOwner || existingIdentity.userId !== phoneOwner.id)) {
      const previousOwner = await prisma.user.findUnique({
        where: { id: existingIdentity.userId },
        select: { phone: true },
      });
      if (previousOwner && !previousOwner.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX)) {
        return {
          success: false,
          code: "WECHAT_ALREADY_BOUND",
          message: "该微信已绑定其他账号，请直接用微信登录，或联系客服处理",
        };
      }
    }
  }

  // 1. 验证码校验：微信手机号快速验证组件（getPhoneNumber）已由微信证明手机号归属，
  //    携带 wxVerifiedPhone 的通道跳过短信验证码；其余通道强制短信校验
  if (wxVerifiedPhone) {
    if (wxVerifiedPhone !== phone || !/^1[3-9]\d{9}$/.test(phone)) {
      return { success: false, code: "INVALID_PARAMS", message: "手机号校验失败" };
    }
  } else {
    if (!code) {
      return { success: false, code: "INVALID_CODE", message: "请输入验证码" };
    }
    const smsResult = await verifyAndConsumeSmsCode(phone, code, getClientIP(request));
    if (!smsResult.valid) {
      return { success: false, code: "INVALID_CODE", message: smsResult.error };
    }
  }

  // 2. 密码处理
  let passwordGenerated = false;
  if (!password && (allowAutoPassword || !!wxVerifiedPhone)) {
    password = generateSecurePassword(24);
    passwordGenerated = true;
  } else if (!password) {
    return { success: false, code: "PASSWORD_REQUIRED", message: "请提供密码或允许自动生成密码" };
  }

  const hashedPassword = await hashPassword(password);

  // 外部身份元数据：昵称/头像快照 + 来源小程序标识（存量数据无后者，仅供管理端展示来源；
  // appId 从环境配置解析，解析不到时为 null）
  const mpClientId = wechatInfo.type === "wechat_bind" ? wechatInfo.mpClientId : undefined;
  const mpAppId = mpClientId ? (resolveMiniprogramCredentials(mpClientId)?.appId ?? null) : null;
  const identityMetadata = {
    nickname: providerNickname,
    avatar: wechatInfo.avatar ?? null,
    ...(mpClientId ? { mpClientId, mpAppId } : {}),
  };

  // 社交头像镜像：仅在"无头像/仍是社交外链"时下载转存，失败回退默认头像
  const mirroredAvatar = await mirrorSocialAvatarForLogin(
    wechatInfo.avatar,
    mirrorTargetAvatar,
    provider
  );
  let mirroredAvatarUsed = false;
  const chooseAvatar = (current: string | null): string | null => {
    if (!mirroredAvatar) return current;
    if (current === mirroredAvatar.url) {
      mirroredAvatarUsed = true;
      return current;
    }
    if (current && !isSocialAvatarUrl(current)) return current;
    mirroredAvatarUsed = true;
    return mirroredAvatar.url;
  };

  // 3-5. 在事务中原子化执行用户查找、冲突解决、创建/更新，消除竞态窗口
  let user;
  let unionIdConflict = false;
  try {
    user = await prisma.$transaction(async (tx) => {
      // 同一微信身份（UnionID 优先，跨小程序共享）的绑定/建号事务串行化，
      // 防止两个小程序并发首登时各自创建独立账号（积分/档案分叉）。
      const identityLockKey =
        isWechatProvider && wechatInfo.unionid
          ? `union:${wechatInfo.unionid}`
          : `openid:${provider}:${identityNamespace}:${wechatInfo.openid}`;
      // 必须用 $executeRaw：pg_advisory_xact_lock 返回 void(OID 2278)，
      // @prisma/adapter-pg 对 $queryRaw 的 void 列会抛 UnsupportedNativeDataType
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wechat_binding'), hashtext(${identityLockKey}))`;

      const oldWechatUser = await tx.user.findFirst({
        // unionid 分支仅限微信系 provider：非微信 unionid 不得与 wechatUnionId 列比对
        where:
          wechatInfo.unionid && isWechatProvider
            ? { OR: [{ wechatUnionId: wechatInfo.unionid }, { wechatOpenId: wechatInfo.openid }] }
            : { wechatOpenId: wechatInfo.openid },
      });

      let foundUser = await tx.user.findUnique({ where: { phone } });

      // 4. 处理账户冲突
      if (oldWechatUser) {
        if (oldWechatUser.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX)) {
          if (foundUser && foundUser.id !== oldWechatUser.id) {
            // 旧临时账户与新手机号账户冲突，清理旧账户
            await tx.user.update({
              where: { id: oldWechatUser.id },
              data: {
                wechatOpenId: `unbound_${oldWechatUser.id}_${wechatInfo.openid}`,
                wechatUnionId: oldWechatUser.wechatUnionId
                  ? `unbound_${oldWechatUser.id}_${oldWechatUser.wechatUnionId}`
                  : null,
              },
            });
          } else if (!foundUser) {
            // 旧临时账户升级为真实账户
            const upgradedAvatar = chooseAvatar(oldWechatUser.avatar);
            if (mirroredAvatar && upgradedAvatar === mirroredAvatar.url) {
              await prepareAvatarReplacement(tx, {
                userId: oldWechatUser.id,
                nextAvatar: upgradedAvatar,
                newUpload: mirroredAvatar,
                allowInactive: true,
              });
            }
            const upgradedUnionId = isWechatProvider
              ? mergeWechatUnionId(oldWechatUser.wechatUnionId, wechatInfo.unionid)
              : null;
            if (upgradedUnionId?.conflict) unionIdConflict = true;
            foundUser = await tx.user.update({
              where: { id: oldWechatUser.id },
              data: {
                phone,
                phoneVerified: true,
                password: hashedPassword,
                nickname: oldWechatUser.nickname?.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX)
                  ? providerNickname || fallbackNickname
                  : oldWechatUser.nickname || providerNickname || fallbackNickname,
                avatar: upgradedAvatar,
                ...(writesLegacyWechatColumn ? { wechatOpenId: wechatInfo.openid } : {}),
                // 非微信系 provider 完全不触碰 wechatUnionId 列（保持原值）
                ...(isWechatProvider && upgradedUnionId
                  ? { wechatUnionId: upgradedUnionId.value }
                  : {}),
              },
            });
          }
        } else {
          // 微信已绑定到真实账户
          if (!foundUser || foundUser.id !== oldWechatUser.id) {
            throw new Error("WECHAT_ALREADY_BOUND");
          }
          // 同手机号重新绑定：后续步骤更新资料
        }
      }

      // 5. 更新或创建用户
      // 需要更新的场景：无旧微信账户 或 旧账户为临时账户 或 同账户重新绑定
      const shouldUpdate =
        !oldWechatUser ||
        oldWechatUser.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX) ||
        foundUser?.id === oldWechatUser.id;

      if (foundUser && shouldUpdate) {
        const nextAvatar = chooseAvatar(foundUser.avatar);
        if (mirroredAvatar && nextAvatar === mirroredAvatar.url) {
          await prepareAvatarReplacement(tx, {
            userId: foundUser.id,
            nextAvatar,
            newUpload: mirroredAvatar,
            allowInactive: true,
          });
        }
        const mergedUnionId = isWechatProvider
          ? mergeWechatUnionId(foundUser.wechatUnionId, wechatInfo.unionid)
          : null;
        if (mergedUnionId?.conflict) unionIdConflict = true;
        foundUser = await tx.user.update({
          where: { id: foundUser.id },
          data: {
            ...(writesLegacyWechatColumn ? { wechatOpenId: wechatInfo.openid } : {}),
            // 非微信系 provider 完全不触碰 wechatUnionId 列（保持原值）
            ...(isWechatProvider && mergedUnionId ? { wechatUnionId: mergedUnionId.value } : {}),
            // 仅当用户尚无密码时才设置（新用户/临时账户升级）；已有密码的用户不受影响
            password: foundUser.password || hashedPassword,
            nickname: foundUser.nickname || providerNickname || fallbackNickname,
            avatar: nextAvatar,
          },
        });
      } else if (!foundUser) {
        const createdAvatar = chooseAvatar(null);
        foundUser = await tx.user.create({
          data: {
            phone,
            password: hashedPassword,
            phoneVerified: true,
            nickname: providerNickname || fallbackNickname,
            avatar: createdAvatar,
            wechatOpenId: writesLegacyWechatColumn ? wechatInfo.openid : null,
            wechatUnionId: isWechatProvider ? wechatInfo.unionid || null : null,
          },
        });
        if (mirroredAvatar && createdAvatar === mirroredAvatar.url) {
          await prepareAvatarReplacement(tx, {
            userId: foundUser.id,
            nextAvatar: createdAvatar,
            newUpload: mirroredAvatar,
            allowInactive: true,
          });
        }
      }

      // 身份冲突检测（全 provider 覆盖）：旧列 oldWechatUser 检测仅覆盖微信系，
      // 小程序/抖音等 openid 从不进旧列，ExternalIdentity 是其唯一冲突检测源。
      // 语义与旧列对齐：原归属为占位账户→允许抢占（身份行随 upsert 自动改挂）；
      // 原归属为真实账户→拒绝改绑（WECHAT_ALREADY_BOUND）。
      const existingIdentity = await tx.externalIdentity.findUnique({
        where: {
          provider_identityNamespace_subjectId: {
            provider,
            identityNamespace,
            subjectId: wechatInfo.openid,
          },
        },
        select: { userId: true },
      });
      if (existingIdentity && existingIdentity.userId !== foundUser.id) {
        const previousOwner = await tx.user.findUnique({
          where: { id: existingIdentity.userId },
          select: { phone: true },
        });
        if (previousOwner && !previousOwner.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX)) {
          throw new Error("WECHAT_ALREADY_BOUND");
        }
      }

      // 双写 ExternalIdentity；小程序以 clientId 命名空间隔离各 AppID 的 OpenID。
      await tx.externalIdentity.upsert({
        where: {
          provider_identityNamespace_subjectId: {
            provider,
            identityNamespace,
            subjectId: wechatInfo.openid,
          },
        },
        update: {
          userId: foundUser.id,
          ...(wechatInfo.unionid ? { unionId: wechatInfo.unionid } : {}),
          metadata: identityMetadata,
        },
        create: {
          userId: foundUser.id,
          provider,
          identityNamespace,
          subjectId: wechatInfo.openid,
          unionId: wechatInfo.unionid ?? null,
          metadata: identityMetadata,
        },
      });

      return foundUser;
    });
  } catch (error) {
    await discardMirroredAvatar(mirroredAvatar);
    if (error instanceof Error && error.message === "WECHAT_ALREADY_BOUND") {
      return {
        success: false,
        code: "WECHAT_ALREADY_BOUND",
        message: "该微信已绑定其他账号，请直接用微信登录，或联系客服处理",
      };
    }
    throw error;
  }

  // 镜像文件已生成但最终未采用（例如并发下已换成自有头像）：清理避免孤儿文件
  if (mirroredAvatar && !mirroredAvatarUsed) {
    await discardMirroredAvatar(mirroredAvatar);
  }

  if (unionIdConflict) {
    apiConsole.warn("[WechatBind] 微信 UnionID 与账户现有值不一致，保留原值", {
      userId: user.id,
      provider,
    });
  }

  if (providerNicknameResult.blocked && providerNicknameResult.reason) {
    await auditNicknameBlocked({
      request,
      userId: user.id,
      source: input.nicknameSource ?? (provider === "douyin" ? "douyin_callback" : "wechat_bind"),
      reason: providerNicknameResult.reason,
      category: providerNicknameResult.category,
    });
  }

  // 6. 校验账号状态
  const statusCheck = await checkUserStatus(user.id);
  if (!statusCheck.valid) {
    return {
      success: false,
      code: "ACCOUNT_DISABLED",
      message: statusCheck.reason || "账号状态异常",
    };
  }

  // 8. 签发双 Token：传了 oauth 参数走 RS256 OAuth 口径（小程序登录），
  //    否则保持内部 HS256 行为（网页绑定/子站兑换路径不变）
  let accessToken: string;
  let refreshToken: string;
  let expiresIn: number | undefined;
  if (input.oauth) {
    ({ accessToken, refreshToken, expiresIn } = await issueOAuthTokens(user, input.oauth, request));
  } else {
    accessToken = await signUserToken({ id: user.id });
    refreshToken = await signRefreshToken({ id: user.id });
    const refreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await saveRefreshToken(
      user.id,
      refreshToken,
      refreshTokenExpiresAt,
      extractDeviceInfo(request)
    );
  }

  logAuthEvent("wechat_bind", {
    userId: user.id,
    identifier: user.phone,
    success: true,
    ip: getClientIP(request),
    ...(unionIdConflict ? { unionIdConflict: true } : {}),
  });

  return {
    success: true,
    data: {
      user: {
        id: user.id,
        phone: user.phone,
        nickname: user.nickname,
        // 绑定接口同时服务主站与子站/小程序：统一输出绝对 URL，
        // 本地存储模式的 /uploads/** 在子站域名下无法直接加载；null 保持 null 由前端兜底
        avatar: user.avatar ? resolveSsoAvatar(user.avatar) : null,
      },
      accessToken,
      refreshToken,
      expiresIn,
      passwordGenerated,
      message: passwordGenerated
        ? "绑定成功，已自动登录。系统已为您生成安全密码，可在个人信息中修改"
        : "绑定成功，已自动登录",
    },
  };
}
