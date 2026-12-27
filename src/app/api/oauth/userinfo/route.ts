/**
 * OAuth 2.0 UserInfo 端点
 * GET /api/oauth/userinfo - 返回当前 Access Token 对应的用户信息
 * PATCH（兼容 PUT）/api/oauth/userinfo - 修改用户资料（需 profile:write scope）
 *
 * PUT 别名原因：微信小程序 wx.request 官方 method 白名单不含 PATCH；
 * DPoP htm 按实际请求方法校验（见 handlePatch 的 method 参数）。
 *
 * GET 按 token 中的 scope claim 裁剪返回字段，敏感字段（phone）脱敏。
 * PATCH 与主站自用 PUT /api/user/profile 共用校验 schema 与生日锁定规则，
 * 资料实际变更时向已授权子项目推送 profile_update webhook。
 *
 * CORS：仅允许已注册 redirect_uri 的 origin。
 */
import { NextRequest, NextResponse, after } from "next/server";
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { getOAuthCorsHeaders } from "@/lib/oauth-cors";
import { scheduleSsoEvent } from "@/lib/sso-audit";
import { maskPhone } from "@/lib/mask-phone";
import { normalizeMembershipLevel, POINT_REDEEM_RATES } from "@/lib/membership";
import { authenticateOAuthResourceRequest, isM2mPayload } from "@/lib/oauth-resource-auth";
import { isAllowedAvatarUrl, updateProfileSchema } from "@/lib/profile-schema";
import {
  checkNicknameContent,
  NICKNAME_BANNED_MESSAGE,
  NICKNAME_INVALID_CHARS_MESSAGE,
} from "@/lib/nickname-policy";
import { auditNicknameBlocked, auditNicknameChange } from "@/lib/nickname-audit";
import { rateLimit } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  isBodyTooLargeError,
  payloadTooLargeResponse,
  readJsonBodyOrDefault,
} from "@/lib/request-body";
import { sendProfileUpdateWebhook, normalizeGender } from "@/lib/profile-webhook";
import { isActiveAccount } from "@/lib/oauth-user-guard";
import { resolveSsoAvatar } from "@/lib/default-avatar";
import { apiConsole } from "@/lib/logger";
import { prepareAvatarReplacement } from "@/lib/avatar-assets";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    // 共享鉴权：CORS → 限流 → Bearer 提取 → token 验证 → 黑名单 → DPoP 绑定验证
    const auth = await authenticateOAuthResourceRequest(request, "GET");
    if (!auth.ok) return auth.response;
    const { payload, ip, resJson } = auth;

    // M2M token（client_credentials grant）：无用户身份，仅返回 sub
    if (isM2mPayload(payload)) {
      scheduleSsoEvent({
        event: "userinfo",
        clientId: payload.client_id,
        ip,
        success: true,
        detail: { type: "client_credentials" },
      });
      return resJson({ sub: payload.id });
    }

    // 从数据库获取最新用户信息
    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: {
        id: true,
        phone: true,
        nickname: true,
        avatar: true,
        birthday: true,
        gender: true,
        status: true,
        membershipLevel: true,
        totalSpent: true,
        createdAt: true,
        // 子站账户面板展示「密码：已设置/未设置」用（仅布尔语义，不暴露哈希）
        password: true,
      },
    });

    if (!isActiveAccount(user)) {
      scheduleSsoEvent({
        event: "userinfo",
        userId: payload.id,
        clientId: payload.client_id,
        ip,
        success: false,
        detail: { reason: "account_disabled" },
      });
      return resJson({ error: "account_disabled", error_description: "账户已被封禁或冻结" }, 403);
    }

    // 按 scope 裁剪返回字段
    const scopes = (payload.scope || "").split(" ").filter(Boolean);
    const response: Record<string, unknown> = {
      sub: user.id,
    };

    if (scopes.includes("profile")) {
      response.nickname = user.nickname;
      // 未自定义头像时回退默认头像的绝对 URL（子项目跨域可直接加载）
      response.avatar = resolveSsoAvatar(user.avatar);
      // OIDC 标准 profile claim；null = 未设置/保密（子站测肤问卷据此预填性别）
      response.gender = user.gender ?? null;
      // 是否已设置密码：子站（如测肤站）账户面板据此展示「已设置/未设置」并选择设置/修改表单
      response.has_password = Boolean(user.password);
      // 主站账号创建时间（UTC ISO 8601）；子站据此展示注册/陪伴时长，不再使用子站本地首次同步时间
      response.account_created_at = user.createdAt ? user.createdAt.toISOString() : null;
    }

    if (scopes.includes("phone")) {
      // phone 为历史非标准 claim 名，为兼容已接入子项目保留；
      // phone_number 为 OIDC 标准 claim 名，两者语义一致（均为脱敏手机号）
      const maskedPhone = maskPhone(user.phone);
      response.phone = maskedPhone;
      response.phone_number = maskedPhone;
    }

    if (scopes.includes("membership")) {
      const normalizedLevel = normalizeMembershipLevel(user.membershipLevel) ?? "REGULAR";
      response.membership_level = normalizedLevel;
      // 累计消费金额（单位：元），供子站（如测肤站）按消费额计算权益配额
      response.total_spent = user.totalSpent;
      // 积分兑礼率（1 积分可兑价值；普通档为 null=不参与积分）：
      // 商城兑换礼品时按 商品价值 ÷ 兑礼率 向下取整折算需扣积分
      response.points_redeem_rate = POINT_REDEEM_RATES[normalizedLevel];
    }

    if (scopes.includes("birthday")) {
      // 与 /api/user/profile 输出格式一致：ISO 8601 字符串，未设置时为 null
      response.birthday = user.birthday ? user.birthday.toISOString() : null;
    }

    scheduleSsoEvent({
      event: "userinfo",
      userId: payload.id,
      clientId: payload.client_id,
      ip,
      success: true,
    });

    return resJson(response);
  } catch (error) {
    apiConsole.error("[OAuth UserInfo] 异常:", error);
    return NextResponse.json(
      { error: "server_error", error_description: "服务器内部错误" },
      { status: 500 }
    );
  }
}

/**
 * 资料修改共享实现：PATCH 与 PUT 别名（微信小程序 wx.request 兼容）走同一逻辑，
 * DPoP htm 按实际请求方法校验。
 */
async function handlePatch(request: NextRequest, method: "PATCH" | "PUT") {
  try {
    const auth = await authenticateOAuthResourceRequest(request, method);
    if (!auth.ok) return auth.response;
    const { payload, ip, resJson } = auth;
    const userAgent = request.headers.get("user-agent") ?? undefined;

    // M2M token 无用户身份，拒绝资料写操作
    if (isM2mPayload(payload)) {
      scheduleSsoEvent({
        event: "userinfo",
        clientId: payload.client_id,
        ip,
        userAgent,
        success: false,
        detail: { action: "profile_update", reason: "m2m_token" },
      });
      return resJson(
        { error: "forbidden", error_description: "M2M token 无用户身份，不支持资料修改" },
        403
      );
    }

    // 写操作要求 token 显式授予 profile:write scope
    const scopes = (payload.scope || "").split(" ").filter(Boolean);
    if (!scopes.includes("profile:write")) {
      scheduleSsoEvent({
        event: "userinfo",
        userId: payload.id,
        clientId: payload.client_id,
        ip,
        userAgent,
        success: false,
        detail: { action: "profile_update", reason: "insufficient_scope" },
      });
      return resJson(
        { error: "insufficient_scope", error_description: "需要 profile:write scope" },
        403,
        { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="profile:write"' }
      );
    }

    // 请求体校验（与主站自用 PUT /api/user/profile 共用 schema）
    const body = await readJsonBodyOrDefault(request, BODY_LIMITS.authJson, undefined);

    // 昵称内容风控：在 schema 校验前显式检查，便于写审计/告警并返回明确错误
    const rawNickname =
      body && typeof body === "object" && "nickname" in body
        ? (body as Record<string, unknown>).nickname
        : undefined;
    if (typeof rawNickname === "string" && rawNickname.trim()) {
      const nicknameCheck = checkNicknameContent(rawNickname);
      if (!nicknameCheck.ok) {
        const nicknameLimit = await rateLimit(`user:${payload.id}`, "nickname-change");
        if (!nicknameLimit.success) {
          return resJson(
            { error: "rate_limited", error_description: "昵称修改过于频繁，请稍后再试" },
            429
          );
        }
        await auditNicknameBlocked({
          request,
          userId: payload.id,
          source: "oauth_userinfo",
          reason: nicknameCheck.reason,
          category: nicknameCheck.category,
        });
        return resJson(
          {
            error: "invalid_request",
            error_description:
              nicknameCheck.reason === "invalid_chars"
                ? NICKNAME_INVALID_CHARS_MESSAGE
                : NICKNAME_BANNED_MESSAGE,
          },
          400
        );
      }
    }

    const result = updateProfileSchema.safeParse(body);
    if (!result.success) {
      return resJson(
        {
          error: "invalid_request",
          error_description: result.error.issues[0]?.message || "参数错误",
        },
        400
      );
    }

    const { nickname, avatar, birthday, gender } = result.data;

    // 更新前读取旧值，用于判断资料是否实际变更（无实际变更不触发 webhook）
    // 以及生日锁定判定
    const previous = await prisma.user.findUnique({
      where: { id: payload.id },
      select: {
        nickname: true,
        avatar: true,
        birthday: true,
        birthdayLocked: true,
        status: true,
        gender: true,
      },
    });

    if (!isActiveAccount(previous)) {
      scheduleSsoEvent({
        event: "userinfo",
        userId: payload.id,
        clientId: payload.client_id,
        ip,
        userAgent,
        success: false,
        detail: { action: "profile_update", reason: "account_disabled" },
      });
      return resJson({ error: "account_disabled", error_description: "账户已被封禁或冻结" }, 403);
    }

    // 昵称实际变更才消耗改名配额（避免子站全量回写未变昵称时误伤其他字段保存）
    const nicknameChanged = nickname !== undefined && (nickname || null) !== previous.nickname;
    if (nicknameChanged) {
      const nicknameLimit = await rateLimit(`user:${payload.id}`, "nickname-change");
      if (!nicknameLimit.success) {
        return resJson(
          { error: "rate_limited", error_description: "昵称修改过于频繁，请稍后再试" },
          429
        );
      }
    }

    // 头像仅允许官网域/OSS 域/站内相对路径：防止外链头像进入 SSO 头像声明被子站加载。
    // 未变更的存量值（历史社交外链）放行回显，避免客户端 read-modify-write 被误拒。
    const avatarChanged = avatar !== undefined && (avatar || null) !== previous.avatar;
    if (avatarChanged && avatar && !isAllowedAvatarUrl(avatar)) {
      return resJson(
        { error: "invalid_request", error_description: "头像地址不合法，请使用官网头像上传接口" },
        400
      );
    }

    // 生日锁定：与主站自用一致——仅以 birthdayLocked 为准，管理员解锁后允许用户修改
    if (birthday !== undefined && previous.birthdayLocked) {
      const targetValue = birthday === "" ? null : birthday;
      const unchanged = (previous.birthday?.getTime() ?? null) === (targetValue?.getTime() ?? null);
      if (!unchanged) {
        scheduleSsoEvent({
          event: "userinfo",
          userId: payload.id,
          clientId: payload.client_id,
          ip,
          userAgent,
          success: false,
          detail: { action: "profile_update", reason: "birthday_locked" },
        });
        return resJson(
          { error: "birthday_locked", error_description: "生日已设置过，如需修改请联系客服" },
          403
        );
      }
    }

    // 生日首次设置（此前未设置且未锁定）才需要并发安全的条件写认领：
    // 防止两个并发请求都通过上方的读-检-写检查后互相覆盖（等效绕过锁定）。
    // 已设置后提交相同值走下方常规更新（上方锁检查已放行"值未变"的情况）。
    const settingNewBirthday =
      birthday !== undefined && birthday !== "" && !previous.birthday && !previous.birthdayLocked;
    if (settingNewBirthday) {
      const claim = await prisma.user.updateMany({
        where: { id: payload.id, birthday: null, birthdayLocked: false },
        data: { birthday, birthdayLocked: true },
      });
      if (claim.count === 0) {
        scheduleSsoEvent({
          event: "userinfo",
          userId: payload.id,
          clientId: payload.client_id,
          ip,
          userAgent,
          success: false,
          detail: { action: "profile_update", reason: "birthday_locked" },
        });
        return resJson(
          { error: "birthday_locked", error_description: "生日已设置过，如需修改请联系客服" },
          403
        );
      }
    }

    const updateData = {
      ...(nickname !== undefined && { nickname: nickname || null }),
      ...(avatar !== undefined && { avatar: avatar || null }),
      // 首次设置已在上方条件写认领；其余生日场景（清除 "" / 同值提交）按原语义处理
      ...(birthday !== undefined &&
        !settingNewBirthday && {
          birthday: birthday === "" ? null : birthday,
          birthdayLocked: birthday === "" ? previous.birthdayLocked : true,
        }),
      // 性别不锁定：null 表示清除（保密）
      ...(gender !== undefined && { gender }),
    };
    const select = {
      id: true,
      nickname: true,
      avatar: true,
      birthday: true,
      gender: true,
      password: true,
      createdAt: true,
    } as const;
    const user =
      avatar !== undefined
        ? await prisma.$transaction(async (tx) => {
            await prepareAvatarReplacement(tx, {
              userId: payload.id,
              nextAvatar: avatar || null,
            });
            return tx.user.update({ where: { id: payload.id }, data: updateData, select });
          })
        : await prisma.user.update({
            where: { id: payload.id },
            data: updateData,
            select,
          });

    // 资料变更后立即失效缓存，与主站 PUT 一致：
    // 主站个人中心（unstable_cache 30s + user-profile tag）不会读到陈旧资料
    revalidateTag("user-profile", { expire: 0 });

    if (nicknameChanged) {
      await auditNicknameChange({
        request,
        userId: payload.id,
        oldNickname: previous.nickname,
        newNickname: user.nickname,
        source: "oauth_userinfo",
      });
    }

    // 昵称/头像/生日/性别有实际变更时，向已授权且配置 webhookUri 的子项目推送 profile_update
    // 事件（fire-and-forget：after 注册保证响应返回后执行，失败不影响本次响应）
    const profileChanged =
      previous.nickname !== user.nickname ||
      previous.avatar !== user.avatar ||
      (previous.birthday?.getTime() ?? null) !== (user.birthday?.getTime() ?? null) ||
      (previous.gender ?? null) !== (user.gender ?? null);
    if (profileChanged) {
      const snapshot = {
        nickname: user.nickname,
        avatar: user.avatar,
        birthday: user.birthday?.toISOString() ?? null,
        gender: normalizeGender(user.gender),
      };
      try {
        after(() => sendProfileUpdateWebhook(payload.id, snapshot));
      } catch {
        // 非请求场景（测试等无 request scope）：降级为 fire-and-forget promise
        void sendProfileUpdateWebhook(payload.id, snapshot);
      }
    }

    scheduleSsoEvent({
      event: "userinfo",
      userId: payload.id,
      clientId: payload.client_id,
      ip,
      userAgent,
      success: true,
      detail: { action: "profile_update" },
    });

    // 返回更新后的 profile claims：与 GET 口径一致，按 scope 裁剪——
    // profile:write 仅是写权限，不自动获得 profile/birthday 读权限
    const response: Record<string, unknown> = { sub: user.id };
    if (scopes.includes("profile")) {
      response.nickname = user.nickname;
      // 与 GET 口径一致：未自定义头像时回退默认头像的绝对 URL
      response.avatar = resolveSsoAvatar(user.avatar);
      response.gender = user.gender ?? null;
      response.has_password = Boolean(user.password);
      response.account_created_at = user.createdAt ? user.createdAt.toISOString() : null;
    }
    if (scopes.includes("birthday")) {
      response.birthday = user.birthday ? user.birthday.toISOString() : null;
    }
    return resJson(response);
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    apiConsole.error("[OAuth UserInfo PATCH] 异常:", error);
    return NextResponse.json(
      { error: "server_error", error_description: "服务器内部错误" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  return handlePatch(request, "PATCH");
}

export async function PUT(request: NextRequest) {
  return handlePatch(request, "PUT");
}

export async function OPTIONS(request: NextRequest) {
  const corsHeaders = await getOAuthCorsHeaders(request);
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
