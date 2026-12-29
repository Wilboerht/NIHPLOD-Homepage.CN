import { NextRequest, NextResponse } from "next/server";
import {
  USER_ACCESS_COOKIE_OPTIONS,
  USER_REFRESH_COOKIE_OPTIONS,
  USER_COOKIE_NAME,
  USER_REFRESH_COOKIE_NAME,
  WECHAT_BIND_COOKIE_NAME,
  WECHAT_BIND_COOKIE_OPTIONS,
} from "@/types/auth";
import { z } from "zod";
import { passwordSchema } from "@/lib/password";
import { verifyWechatBindToken, consumeWechatBindToken, releaseWechatBindToken } from "@/lib/jwt";
import { resolveWechatBinding } from "@/lib/wechat-binding";
import { getMiniprogramPhone } from "@/lib/wechat";
import { recordLoginConsent } from "@/lib/login-consent";
import {
  DEFAULT_MINIPROGRAM_CLIENT_ID,
  resolveMiniprogramCredentials,
  resolveMiniprogramOAuthScopes,
} from "@/lib/miniprogram-clients";
import { getOAuthClientByClientId } from "@/lib/oauth-client";
import { apiConsole } from "@/lib/logger";
import { logAuthEvent } from "@/lib/auth-logger";
import { getClientIP } from "@/lib/client-ip";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasBrowserOrigin } from "@/lib/request-origin";
import { rateLimit } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  invalidJsonResponse,
  isBodyTooLargeError,
  isInvalidJsonError,
  payloadTooLargeResponse,
  readJsonBody,
} from "@/lib/request-body";

/**
 * 微信绑定表单
 * 密码现在是可选的（如果不提供，会自动生成）
 * bindToken：可选，小程序等无 Cookie 环境通过 body 传递（优先于 Cookie）
 * 注意：provider 不接受客户端指定——平台归属以 bindToken 载荷为准（签发入口已知平台），
 * 避免恶意客户端错标平台污染 ExternalIdentity 数据
 */
const bindSchema = z.object({
  phone: z
    .string()
    .regex(/^1[3-9]\d{9}$/, "请输入正确的手机号")
    .optional(),
  code: z.string().length(6, "验证码为6位数字").optional(),
  // 微信手机号快速验证授权码：仅 bindToken 通道（小程序等无 Cookie 环境）可用，
  // 浏览器 Cookie 通道维持短信验证码不变
  phoneCode: z.string().min(1).max(256).optional(),
  password: passwordSchema.optional(),
  allowAutoPassword: z.boolean().default(false),
  bindToken: z.string().max(4096).optional(),
  privacyConsent: z.boolean().optional(),
  termsConsent: z.boolean().optional(),
  marketingConsent: z.boolean().optional(),
});

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  // 已成功占用的一次性 bindToken jti：异常兜底时释放，避免服务端异常后用户被锁在 BIND_TOKEN_USED
  let consumedBindJti: string | null = null;
  // IP 速率限制（防爆破）
  const clientIP = getClientIP(request);
  const ipLimit = await rateLimit(clientIP, "wechat-bind");
  if (!ipLimit.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "TOO_MANY_REQUESTS",
          message: "请求过于频繁，请稍后再试",
        },
      },
      { status: 429 }
    );
  }

  try {
    const body = await readJsonBody(request, BODY_LIMITS.authJson);

    const result = bindSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: result.error.issues[0]?.message,
          },
        },
        { status: 400 }
      );
    }

    // CSRF 校验：body 携带 bindToken 的非浏览器通道（小程序等）无 Cookie，无法双端比对，予以豁免。
    // 豁免前提：请求不得携带浏览器来源头 —— 小程序 wx.request 可能携带
    // `https://servicewechat.com/...` Referer，已由 hasBrowserOrigin 识别为原生请求；
    // 浏览器发起的跨站 POST（含 text/plain 简单请求）强制携带 Origin 或非小程序 Referer，
    // 因此即使带 bindToken 也仍走 CSRF 校验，杜绝跨站滥用该豁免发起登录 CSRF（与
    // /api/auth/send-code 对 bind 通道的豁免口径一致）。豁免安全性：绑定必须通过 SMS
    // 验证码（攻击者无法获取），且 bindToken 为服务端签名 JWT，不可伪造。
    const browserOrigin = hasBrowserOrigin(request);
    if ((!result.data.bindToken || browserOrigin) && !validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const { phoneCode, password, allowAutoPassword } = result.data;

    // body 中的 bindToken 优先（小程序等无 Cookie 环境），其次读 Cookie（官网浏览器场景）
    const bindToken = result.data.bindToken || request.cookies.get(WECHAT_BIND_COOKIE_NAME)?.value;
    if (!bindToken) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "BIND_TOKEN_EXPIRED",
            message: "微信授权已过期，请重新获取授权",
          },
        },
        { status: 400 }
      );
    }

    // 验证绑定 token
    const wechatInfo = await verifyWechatBindToken(bindToken);
    if (!wechatInfo) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_BIND_TOKEN",
            message: "微信授权无效或已过期，请重新获取授权",
          },
        },
        { status: 400 }
      );
    }

    // 一次性 jti 原子占用（防并发重放）：占用失败视为已使用，直接拒绝。
    // 绑定业务失败（验证码错误等）时释放占用，允许用户用同一 token 重试。
    const bindJti = wechatInfo.jti ?? null;
    if (bindJti && !(await consumeWechatBindToken(bindJti))) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "BIND_TOKEN_USED",
            message: "该微信授权已使用，请重新获取微信授权",
          },
        },
        { status: 400 }
      );
    }
    if (bindJti) consumedBindJti = bindJti;

    /** 绑定业务失败：释放 jti 占用后返回错误（允许重试） */
    const failAndRelease = async (body: unknown, status: number): Promise<NextResponse> => {
      if (bindJti) {
        try {
          await releaseWechatBindToken(bindJti);
        } catch {
          // 释放失败仅告警：最坏情况要求用户重新扫码
        }
      }
      return NextResponse.json(body, { status });
    };

    // 通道解析：
    // - phoneCode 通道：微信手机号快速验证组件已证明手机号归属，免短信验证码；
    //   仅限 bindToken（body）通道，浏览器 Cookie 通道不支持（保持短信验证）
    // - 短信通道：手机号 + 6 位验证码（原有行为）
    let phone: string | undefined;
    let smsCode: string | undefined;
    let wxVerifiedPhone: string | undefined;

    if (phoneCode) {
      if (!result.data.bindToken) {
        return await failAndRelease(
          {
            success: false,
            error: { code: "INVALID_PARAMS", message: "微信手机号授权仅限 bindToken 通道使用" },
          },
          400
        );
      }
      // 多小程序：按 bindToken 载荷中的 mpClientId 选微信凭证（缺失时回退缺省客户端）；
      // phoneCode 由对应小程序 getPhoneNumber 按钮签发，必须用同 AppID 的 access_token 换取
      const mpClientId = wechatInfo.mpClientId;
      const credentials = resolveMiniprogramCredentials(
        mpClientId ?? DEFAULT_MINIPROGRAM_CLIENT_ID
      );
      if (!credentials) {
        apiConsole.error(
          `[WechatBind] 小程序客户端凭证未配置: ${mpClientId ?? DEFAULT_MINIPROGRAM_CLIENT_ID}`
        );
        return await failAndRelease(
          {
            success: false,
            error: { code: "PHONE_CODE_FAILED", message: "获取微信手机号失败，请重试或使用验证码" },
          },
          400
        );
      }
      try {
        wxVerifiedPhone = await getMiniprogramPhone(phoneCode, credentials);
      } catch (error) {
        apiConsole.error("[WechatBind] getPhoneNumber 换取失败:", error);
        return await failAndRelease(
          {
            success: false,
            error: { code: "PHONE_CODE_FAILED", message: "获取微信手机号失败，请重试或使用验证码" },
          },
          400
        );
      }
      if (!/^1[3-9]\d{9}$/.test(wxVerifiedPhone)) {
        return await failAndRelease(
          {
            success: false,
            error: { code: "PHONE_INVALID", message: "微信手机号格式异常，请使用验证码绑定" },
          },
          400
        );
      }
      phone = wxVerifiedPhone;
    } else {
      phone = result.data.phone;
      smsCode = result.data.code;
      if (!phone || !smsCode) {
        return await failAndRelease(
          {
            success: false,
            error: {
              code: "INVALID_PARAMS",
              message: "请输入手机号和验证码，或使用微信手机号授权",
            },
          },
          400
        );
      }
    }

    // 小程序 bindToken 通道：签发 RS256 OAuth 双 Token（aud=来源小程序 clientId），
    // 与 /api/auth/wechat/miniprogram-login 保持一致；否则小程序刷新/资源接口会因
    // legacy HS256 token 缺少 client_id/aud 而不被 OAuth 端点接受。
    // 浏览器 Cookie 通道（无 body bindToken）保持原有 HS256 内部会话行为。
    let oauthOptions:
      | { clientId: string; scope: string; accessTokenTtlSeconds: number }
      | undefined;
    if (result.data.bindToken) {
      const mpClientId =
        (wechatInfo.type === "wechat_bind" ? wechatInfo.mpClientId : undefined) ||
        DEFAULT_MINIPROGRAM_CLIENT_ID;
      const mpClient = await getOAuthClientByClientId(mpClientId);
      if (!mpClient || !mpClient.isActive || !mpClient.isPublic) {
        apiConsole.error(
          `[WechatBind] OAuth Client "${mpClientId}" 不存在、已停用或不是 public client`
        );
        return await failAndRelease(
          {
            success: false,
            error: { code: "OAUTH_CLIENT_MISSING", message: "登录服务配置异常，请稍后再试" },
          },
          500
        );
      }
      const baseScopes = "openid profile phone membership profile:write birthday";
      const additionalScopes = resolveMiniprogramOAuthScopes(mpClientId);
      const requested = [...baseScopes.split(" "), ...additionalScopes];
      const granted = [...new Set(requested)].filter(
        (scope) => scope === "openid" || mpClient.scopes.includes(scope)
      );
      if (granted.length === 0) {
        apiConsole.error(`[WechatBind] OAuth Client "${mpClientId}" 没有可用 scope`);
        return await failAndRelease(
          {
            success: false,
            error: { code: "OAUTH_CLIENT_MISSING", message: "登录服务配置异常，请稍后再试" },
          },
          500
        );
      }
      oauthOptions = {
        clientId: mpClient.clientId,
        scope: granted.join(" "),
        accessTokenTtlSeconds: mpClient.accessTokenTtlSeconds,
      };
    }

    const bindingResult = await resolveWechatBinding({
      phone,
      code: smsCode,
      wxVerifiedPhone,
      password,
      allowAutoPassword,
      wechatInfo,
      request,
      oauth: oauthOptions,
      // provider 只取 bindToken 载荷（签发入口已知平台），缺省回落 wechat_open（resolveWechatBinding 内默认）
      provider: wechatInfo.type === "wechat_bind" ? wechatInfo.provider : undefined,
    });

    if (!bindingResult.success) {
      return await failAndRelease(
        { success: false, error: { code: bindingResult.code, message: bindingResult.message } },
        bindingResult.code === "ACCOUNT_DISABLED" ? 403 : 400
      );
    }

    const { user, accessToken, refreshToken, expiresIn, passwordGenerated, message } =
      bindingResult.data;

    await recordLoginConsent({
      userId: user.id,
      request,
      ip: clientIP,
      privacyConsent: result.data.privacyConsent,
      termsConsent: result.data.termsConsent,
      marketingConsent: result.data.marketingConsent,
    });

    // bindToken 通道（小程序等无 Cookie 环境）Cookie 无效，改为在 body 返回双 Token
    const responseData: Record<string, unknown> = { user, message, passwordGenerated };
    if (result.data.bindToken) {
      responseData.accessToken = accessToken;
      responseData.refreshToken = refreshToken;
      if (typeof expiresIn === "number") responseData.expiresIn = expiresIn;
    }

    const response = NextResponse.json({
      success: true,
      data: responseData,
    });

    // 设置 Access Token Cookie（8 小时）
    response.cookies.set(USER_COOKIE_NAME, accessToken, USER_ACCESS_COOKIE_OPTIONS);
    // 设置 Refresh Token Cookie（30 天，使用统一配置 USER_REFRESH_COOKIE_OPTIONS）
    response.cookies.set(USER_REFRESH_COOKIE_NAME, refreshToken, USER_REFRESH_COOKIE_OPTIONS);
    // 清除临时绑定 token
    response.cookies.set(WECHAT_BIND_COOKIE_NAME, "", { ...WECHAT_BIND_COOKIE_OPTIONS, maxAge: 0 });

    logAuthEvent("wechat_bind", {
      userId: user.id,
      identifier: user.phone,
      success: true,
      ip: getClientIP(request),
    });

    return response;
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    if (isInvalidJsonError(error)) return invalidJsonResponse();
    if (consumedBindJti) {
      try {
        await releaseWechatBindToken(consumedBindJti);
      } catch {
        // 释放失败仅告警：最坏情况要求用户重新获取微信授权
      }
    }
    apiConsole.error("[WechatBind] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "服务暂时不可用，请稍后重试",
        },
      },
      { status: 500 }
    );
  }
}
