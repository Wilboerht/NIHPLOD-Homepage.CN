/**
 * 内部 API v1：子站微信授权信息兑换（跨域场景）
 * POST /api/v1/internal/wechat/exchange
 *
 * 解决子站无法读取官网 __Host-wechat_bind_token Cookie 的问题：
 * 官网微信回调把微信用户信息打包成短期签名 JWT（wechat_exchange_token）通过 URL 传给子站，
 * 子站凭此 token 调用本接口完成用户查找/创建/绑定，并获取登录凭证。
 *
 * 认证方式：与 /api/v1/internal/wechat/send-template 一致的 HMAC-SHA256 签名。
 *
 * Body：
 *   wechatExchangeToken: string  （必填，官网回调下发的 exchange token）
 *   phone?: string              （可选，手机号）
 *   code?: string               （可选，短信验证码）
 *   password?: string           （可选，绑定手机号时使用的密码）
 *   allowAutoPassword?: boolean （可选，未提供密码时是否自动生成，默认 false，需前端显式传 true）
 *
 * 响应：
 *   success: true
 *   data: {
 *     user: { id, phone, nickname, avatar },
 *     accessToken: string,
 *     refreshToken: string,
 *     bindingRequired: boolean,
 *     message?: string,
 *     passwordGenerated?: boolean,
 *   }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { WECHAT_PLACEHOLDER_PHONE_PREFIX } from "@/types/auth";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  verifyInternalApiSignature,
  canonicalizeQuery,
  isProjectAllowed,
  isTimestampValid,
  checkAndRecordNonce,
  hashRequestBody,
} from "@/lib/internal-api";
import {
  signUserToken,
  signRefreshToken,
  verifyWechatExchangeToken,
  releaseWechatExchangeToken,
} from "@/lib/jwt";
import { saveRefreshToken, extractDeviceInfo } from "@/lib/auth-security";
import { upsertIdentity } from "@/lib/external-identity";
import { checkUserStatus } from "@/lib/auth";
import { passwordSchema } from "@/lib/password";
import {
  issueOAuthTokens,
  resolveWechatBinding,
  type WechatOAuthIssueOptions,
} from "@/lib/wechat-binding";
import { sanitizeProviderNickname } from "@/lib/nickname-policy";
import { auditNicknameBlocked } from "@/lib/nickname-audit";
import { resolveSsoAvatar } from "@/lib/default-avatar";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { logAuthEvent } from "@/lib/auth-logger";
import { readInternalApiBody } from "@/lib/request-body";
import { recordLoginConsent } from "@/lib/login-consent";
import { getConsentStatus } from "@/lib/consent-status";

const exchangeSchema = z.object({
  wechatExchangeToken: z.string().min(1, "缺少微信授权 exchange token"),
  phone: z
    .string()
    .regex(/^1[3-9]\d{9}$/, "请输入正确的手机号")
    .optional(),
  code: z
    .string()
    .regex(/^\d{6}$/, "验证码为6位数字")
    .optional(),
  password: passwordSchema.optional(),
  allowAutoPassword: z.boolean().default(false),
  privacyConsent: z.boolean().optional(),
  termsConsent: z.boolean().optional(),
  marketingConsent: z.boolean().optional(),
  /**
   * 可选：为子站签发 OAuth access/refresh token（而不是内部 user token）。
   * 仅允许 project=advisor 的调用方使用，client 必须存在且启用。
   */
  oauthClientId: z.string().min(1).max(128).optional(),
});

// 本端点允许的 project 白名单：微信授权兑换对所有已接入子站开放
const ALLOWED_PROJECTS = ["advisor", "mall"] as const;

/**
 * 解析子站 OAuth 签发参数。
 *
 * 只有 advisor 子站拥有 C 端 OAuth client；其他子站继续使用内部 user token。
 * 调用方不能凭一个 advisor HMAC key 为任意 client 签发 token：client 必须
 * 已存在、启用，且由主站配置的 advisor OAuth client 白名单约束。
 */
async function resolveWechatOAuthOptions(
  clientId: string | undefined,
  project: string
): Promise<WechatOAuthIssueOptions | null> {
  if (!clientId) return null;
  if (project !== "advisor") {
    throw new Error("OAUTH_CLIENT_NOT_ALLOWED");
  }
  const allowedClientId = process.env.ADVISOR_OAUTH_CLIENT_ID?.trim();
  if (!allowedClientId) {
    throw new Error("OAUTH_CLIENT_NOT_CONFIGURED");
  }
  if (clientId !== allowedClientId) {
    throw new Error("OAUTH_CLIENT_NOT_ALLOWED");
  }
  const client = await prisma.oAuthClient.findUnique({
    where: { clientId },
    select: {
      clientId: true,
      isActive: true,
      scopes: true,
      accessTokenTtlSeconds: true,
    },
  });
  if (!client || !client.isActive) {
    throw new Error("OAUTH_CLIENT_INACTIVE");
  }
  const requiredAccountScopes = ["phone:write", "password:write"];
  const missingScopes = requiredAccountScopes.filter(
    (scope) => !client.scopes.includes(scope)
  );
  if (missingScopes.length > 0) {
    apiConsole.warn("[WechatExchange] advisor OAuth client 缺少账号写权限 scope", {
      clientId: client.clientId,
      missingScopes,
    });
  }
  const safeDefaultScopes = [
    "openid",
    "profile",
    "phone",
    "membership",
    "birthday",
    "profile:write",
    "phone:write",
    "password:write",
  ];
  const configuredScopes = (process.env.ADVISOR_OAUTH_EXCHANGE_SCOPES || "")
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  const scopes = client.scopes.filter((scope) =>
    configuredScopes.length > 0
      ? configuredScopes.includes(scope)
      : safeDefaultScopes.includes(scope)
  );
  if (scopes.length === 0) {
    throw new Error("OAUTH_CLIENT_NOT_ALLOWED");
  }
  return {
    clientId: client.clientId,
    scope: scopes.join(" "),
    accessTokenTtlSeconds: client.accessTokenTtlSeconds,
  };
}

async function safeConsentStatus(userId: string) {
  try {
    return await getConsentStatus(userId);
  } catch (error) {
    apiConsole.warn("[WechatExchange] 查询同意状态失败，按无需升级处理", error);
    return { required: false, missing: [], versions: { privacy: "", terms: "" } };
  }
}

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let consumedExchangeToken: string | null = null;
  const releaseConsumedToken = async () => {
    if (!consumedExchangeToken) return;
    const token = consumedExchangeToken;
    consumedExchangeToken = null;
    await releaseWechatExchangeToken(token).catch((releaseError) => {
      apiConsole.warn("[InternalApiV1] 释放未完成兑换的 token 失败:", releaseError);
    });
  };

  try {
    // 1. IP 速率限制
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "default", { maxRequests: 60, windowMs: 60 * 1000 });
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
        { status: 429 }
      );
    }

    // 2. 读取并校验鉴权头
    const key = request.headers.get("x-internal-api-key");
    const signature = request.headers.get("x-internal-api-signature");
    const timestampHeader = request.headers.get("x-internal-api-timestamp");
    const nonce = request.headers.get("x-internal-api-nonce");

    if (!key || !signature || !timestampHeader || !nonce) {
      return NextResponse.json(
        { success: false, error: { code: "MISSING_AUTH", message: "缺少鉴权头" } },
        { status: 401 }
      );
    }

    const timestamp = parseInt(timestampHeader, 10);
    if (Number.isNaN(timestamp) || !isTimestampValid(timestamp)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_TIMESTAMP", message: "请求时间戳无效或已过期" } },
        { status: 401 }
      );
    }

    // 3. 读取 body 并校验签名（nonce 在验签通过后才消费，避免签名错误的请求烧掉 nonce）
    const bodyText = await readInternalApiBody(request);
    const bodyHash = await hashRequestBody(bodyText);
    const path = "/api/v1/internal/wechat/exchange";

    const config = verifyInternalApiSignature(
      key,
      signature,
      "POST",
      path,
      timestamp,
      nonce,
      bodyHash,
      { query: canonicalizeQuery(new URL(request.url).search) }
    );

    if (!config) {
      apiConsole.warn(`[InternalApiV1] 签名验证失败，key: ${key}, ip: ${ip}`);
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "签名验证失败" } },
        { status: 401 }
      );
    }

    if (!isProjectAllowed(config, ALLOWED_PROJECTS)) {
      apiConsole.warn(
        `[InternalApiV1] project ${config.project} 无权访问 ${path}，key: ${key}, ip: ${ip}`
      );
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN_PROJECT", message: "该密钥无权访问此端点" } },
        { status: 403 }
      );
    }

    if (!(await checkAndRecordNonce(nonce))) {
      return NextResponse.json(
        { success: false, error: { code: "REPLAY_ATTACK", message: "重复的请求 nonce" } },
        { status: 401 }
      );
    }

    // 4. 解析业务参数
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_JSON", message: "请求体不是合法 JSON" } },
        { status: 400 }
      );
    }

    const parsed = exchangeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: "参数错误", details: parsed.error.issues },
        },
        { status: 400 }
      );
    }

    const { wechatExchangeToken, phone, code, password, allowAutoPassword, oauthClientId } =
      parsed.data;

    let oauth: WechatOAuthIssueOptions | null = null;
    try {
      oauth = await resolveWechatOAuthOptions(oauthClientId, config.project);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code =
        message === "OAUTH_CLIENT_NOT_CONFIGURED"
          ? "OAUTH_CLIENT_NOT_CONFIGURED"
          : message === "OAUTH_CLIENT_INACTIVE"
            ? "OAUTH_CLIENT_INACTIVE"
            : "OAUTH_CLIENT_NOT_ALLOWED";
      return NextResponse.json(
        {
          success: false,
          error: {
            code,
            message:
              code === "OAUTH_CLIENT_NOT_CONFIGURED"
                ? "主站未配置 advisor OAuth client"
                : "子站 OAuth client 无效或未启用",
          },
        },
        { status: code === "OAUTH_CLIENT_NOT_CONFIGURED" ? 500 : 403 }
      );
    }

    // 5. 验证并暂时消费 exchange token；需要继续绑定或业务失败时释放，成功后保持已消费状态
    const wechatInfo = await verifyWechatExchangeToken(wechatExchangeToken);
    if (!wechatInfo) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_EXCHANGE_TOKEN", message: "微信授权已过期或无效，请重新扫码" },
        },
        { status: 400 }
      );
    }
    consumedExchangeToken = wechatExchangeToken;

    apiConsole.info("[InternalApiV1] 微信 exchange token 已验证", {
      ip,
      flow: phone && code ? "bind" : "login",
      userAgent: request.headers.get("user-agent") || undefined,
    });

    // 6. 查找现有微信用户
    const oldWechatUser = await prisma.user.findFirst({
      where: wechatInfo.unionid
        ? { OR: [{ wechatUnionId: wechatInfo.unionid }, { wechatOpenId: wechatInfo.openid }] }
        : { wechatOpenId: wechatInfo.openid },
    });

    // 7. 如果提供了手机号和验证码，执行绑定流程
    if (phone && code) {
      const bindingResult = await resolveWechatBinding({
        phone,
        code,
        password,
        allowAutoPassword,
        wechatInfo,
        request,
        nicknameSource: "wechat_exchange",
        oauth: oauth ?? undefined,
      });

      if (!bindingResult.success) {
        await releaseConsumedToken();
        return NextResponse.json(
          { success: false, error: { code: bindingResult.code, message: bindingResult.message } },
          { status: bindingResult.code === "ACCOUNT_DISABLED" ? 403 : 400 }
        );
      }

      await recordLoginConsent({
        userId: bindingResult.data.user.id,
        request,
        ip: getClientIP(request),
        privacyConsent: parsed.data.privacyConsent,
        termsConsent: parsed.data.termsConsent,
        marketingConsent: parsed.data.marketingConsent,
        channel: oauth?.clientId,
      });
      const consentStatus = await safeConsentStatus(bindingResult.data.user.id);
      return NextResponse.json({
        success: true,
        data: {
          ...bindingResult.data,
          bindingRequired: false,
          consentRequired: consentStatus.required,
          consentUri: consentStatus.required ? "/consent" : null,
        },
      });
    }

    // 8. 未提供手机号：检查该微信是否已绑定有效账户
    if (!oldWechatUser || oldWechatUser.phone.startsWith(WECHAT_PLACEHOLDER_PHONE_PREFIX)) {
      await releaseConsumedToken();
      return NextResponse.json({
        success: true,
        data: {
          bindingRequired: true,
          user: null,
          accessToken: null,
          refreshToken: null,
        },
      });
    }

    // 9. 已绑定有效账户，直接登录
    return await finalizeLogin(
      oldWechatUser,
      wechatInfo,
      false,
      request,
      wechatExchangeToken,
      oauth ?? undefined,
      parsed.data,
      releaseConsumedToken
    );
  } catch (error) {
    await releaseConsumedToken().catch((releaseError) => {
      apiConsole.warn("[InternalApiV1] 释放未完成兑换的 token 失败:", releaseError);
    });
    apiConsole.error("[InternalApiV1] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } },
      { status: 500 }
    );
  }
}

async function finalizeLogin(
  user: {
    id: string;
    phone: string;
    nickname: string | null;
    avatar: string | null;
  },
  wechatInfo: {
    openid: string;
    unionid?: string;
    nickname?: string;
    avatar?: string;
  },
  passwordGenerated: boolean,
  request: NextRequest,
  exchangeToken?: string,
  oauth?: WechatOAuthIssueOptions,
  consent?: {
    privacyConsent?: boolean;
    termsConsent?: boolean;
    marketingConsent?: boolean;
  },
  releaseConsumedToken?: () => Promise<void>
) {
  // 校验账号状态
  const statusCheck = await checkUserStatus(user.id);
  if (!statusCheck.valid) {
    // 业务失败：释放一次性 exchange token，允许用户处理后重试
    if (releaseConsumedToken) await releaseConsumedToken();
    return NextResponse.json(
      {
        success: false,
        error: { code: "ACCOUNT_DISABLED", message: statusCheck.reason || "账号状态异常" },
      },
      { status: 403 }
    );
  }

  await recordLoginConsent({
    userId: user.id,
    request,
    ip: getClientIP(request),
    privacyConsent: consent?.privacyConsent,
    termsConsent: consent?.termsConsent,
    marketingConsent: consent?.marketingConsent,
    channel: oauth?.clientId,
  });
  const consentStatus = await safeConsentStatus(user.id);

  // 第三方昵称合规兜底：违规昵称不落库、不进 ExternalIdentity 元数据
  const providerNickname = sanitizeProviderNickname(wechatInfo.nickname);
  const safeNickname = providerNickname.nickname;

  if (providerNickname.blocked && providerNickname.reason) {
    await auditNicknameBlocked({
      request,
      userId: user.id,
      source: "wechat_exchange",
      reason: providerNickname.reason,
      category: providerNickname.category,
    });
  }

  // 更新微信信息 + 双写 ExternalIdentity（多平台聚合框架）：子站扫码登录来自开放平台
  // （exchange token 不携带登录类型，mp 经子站回流的极少数场景统一记为 wechat_open）；
  // 同事务执行保证双写一致性
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        wechatOpenId: wechatInfo.openid,
        wechatUnionId: wechatInfo.unionid || undefined,
        nickname: user.nickname || safeNickname || null,
        // 头像已在官网回调/绑定阶段镜像到自有存储；此处不再采纳第三方热链，
        // 避免 CSP 拦截/过期外链落库（无头像时保持 null → 默认头像）
        avatar: user.avatar,
      },
    });
    await upsertIdentity(
      user.id,
      "wechat_open",
      wechatInfo.openid,
      wechatInfo.unionid,
      {
        nickname: safeNickname,
        avatar: wechatInfo.avatar ?? null,
      },
      tx
    );
  });

  // 签发双 Token：advisor 子站使用 OAuth access/refresh token，其余调用方保持
  // 内部 user token（C 端接口鉴权口径不同，不能混用）。
  let accessToken: string;
  let refreshToken: string;
  let expiresIn: number | undefined;
  if (oauth) {
    ({ accessToken, refreshToken, expiresIn } = await issueOAuthTokens(
      { id: user.id, phone: user.phone },
      oauth,
      request
    ));
  } else {
    accessToken = await signUserToken({ id: user.id });
    refreshToken = await signRefreshToken({ id: user.id });
    const refreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await saveRefreshToken(user.id, refreshToken, refreshTokenExpiresAt, extractDeviceInfo(request));
  }

  logAuthEvent("user_login", {
    userId: user.id,
    identifier: user.phone,
    success: true,
    method: "wechat",
    ip: getClientIP(request),
  });

  if (exchangeToken) {
    // exchangeToken 已在 verifyWechatExchangeToken 中原子化消费，无需重复标记
  }

  return NextResponse.json({
    success: true,
    data: {
      user: {
        id: user.id,
        phone: user.phone,
        nickname: user.nickname,
        // 子站跨域消费：相对路径补全为绝对 URL；null 保持 null 由前端兜底
        avatar: user.avatar ? resolveSsoAvatar(user.avatar) : null,
      },
      accessToken,
      refreshToken,
      ...(expiresIn !== undefined ? { expiresIn } : {}),
      bindingRequired: false,
      consentRequired: consentStatus.required,
      consentUri: consentStatus.required ? "/consent" : null,
      passwordGenerated,
      message: passwordGenerated
        ? "绑定成功，已自动登录。系统已为您生成安全密码，可在个人信息中修改"
        : "绑定成功，已自动登录",
    },
  });
}
