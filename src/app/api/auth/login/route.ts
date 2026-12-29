/**
 * 手机号验证码登录 API（仅登录，不自动注册）
 * POST /api/auth/login
 *
 * 安全增强：
 * - 请求速率限制
 * - 账户防爆破保护（失败5次后锁定30分钟）
 * - 登录失败记录
 * - 双Token机制（Access Token + Refresh Token）
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { signUserToken, signRefreshToken } from "@/lib/jwt";
import {
  USER_ACCESS_COOKIE_OPTIONS,
  USER_REFRESH_COOKIE_OPTIONS,
  USER_COOKIE_NAME,
  USER_REFRESH_COOKIE_NAME,
} from "@/types/auth";
import {
  recordLoginAttempt,
  saveRefreshToken,
  clearLoginAttempts,
  extractDeviceInfo,
} from "@/lib/auth-security";
import { rateLimit, getClientIP as getRateLimitClientIP } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  invalidJsonResponse,
  isBodyTooLargeError,
  isInvalidJsonError,
  payloadTooLargeResponse,
  readJsonBody,
} from "@/lib/request-body";
import { verifySmsCodeWithLimit, SMS_CODE_MAX_ATTEMPTS } from "@/lib/sms";
import { apiConsole } from "@/lib/logger";
import { maskPhone } from "@/lib/mask-phone";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { getConsentStatus } from "@/lib/privacy-consent";
import { recordLoginConsent } from "@/lib/login-consent";
import { z } from "zod";

// 手机号验证码登录
const loginSchema = z.object({
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号"),
  code: z.string().regex(/^\d{6}$/, "验证码为6位数字"),
  privacyConsent: z.boolean().optional(),
  termsConsent: z.boolean().optional(),
  marketingConsent: z.boolean().optional(),
});

// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  // 1. 项目级速率限制（防止滥用，在 body 解析之前，避免大 payload 绕过限流）
  const clientIP = getRateLimitClientIP(request);
  const ipLimit = await rateLimit(clientIP, "login");
  if (!ipLimit.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "TOO_MANY_REQUESTS",
          message: "登录尝试过于频繁，请稍后再试",
        },
      },
      { status: 429 }
    );
  }

  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const body = await readJsonBody(request, BODY_LIMITS.authJson);

    // 参数验证
    const result = loginSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: result.error.issues[0]?.message || "参数错误",
          },
        },
        { status: 400 }
      );
    }

    const { phone, code } = result.data;

    // 注意：短信登录不检查密码失败锁定。
    // 短信验证码本身是一次性凭证，已有单码 attempts + IP/手机号限流；
    // 若共用密码锁定，攻击者可仅凭手机号用错误密码锁死受害者所有登录方式（锁号 DoS）。
    // 密码登录仍保留账户锁定，短信登录成功后 clearLoginAttempts 会解除密码锁定。

    // 3. 查找验证码
    // attempts 上限兜底：达到 SMS_CODE_MAX_ATTEMPTS 的码视同无效（正常已被作废标记 used）
    const smsCode = await prisma.smsCode.findFirst({
      where: {
        phone,
        type: "login",
        used: false,
        attempts: { lt: SMS_CODE_MAX_ATTEMPTS },
        expiresAt: { gte: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });

    if (!smsCode) {
      // 验证码类失败不计入账户锁定池（与 register 口径一致）：否则攻击者无需任何验证码，
      // 对受害者手机号连发错误验证码即可触发锁号 DoS。防爆破由单码失败计数承担
      // （recordSmsCodeFailure 递增 attempts，达上限自动作废该验证码）。
      // 无可用码与码不匹配统一返回 CODE_INVALID，避免泄露验证码状态
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "CODE_INVALID",
            message: "验证码错误或已过期",
          },
        },
        { status: 400 }
      );
    }

    // IP 绑定校验（核销之前执行，失败不烧码）：验证码使用 IP 需与发送 IP 一致（可配置）
    if (process.env.SMS_VERIFY_IP_BIND === "true" && smsCode.ipAddress) {
      const verifyIp = getRateLimitClientIP(request);
      if (verifyIp !== smsCode.ipAddress) {
        apiConsole.warn(
          `[Login] IP 不匹配: 发送IP=${smsCode.ipAddress}, 校验IP=${verifyIp}, 手机=${maskPhone(phone)}`
        );
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "IP_MISMATCH",
              message: "验证环境异常，请重新获取验证码",
            },
          },
          { status: 400 }
        );
      }
    }

    // 4. 验证码校验
    if (!(await verifySmsCodeWithLimit(phone, code, "login", smsCode.id))) {
      // 验证码类失败不写入 LoginAttempt（不计入账户锁定池，与 register 口径一致）：
      // 防止攻击者无需验证码即可通过连发错误验证码锁定受害者账号（锁号 DoS）

      return NextResponse.json(
        {
          success: false,
          error: {
            code: "CODE_INVALID",
            message: "验证码错误或已过期",
          },
        },
        { status: 400 }
      );
    }

    // 原子核销验证码（updateMany + used:false 防止并发重用）。
    // 核销先于用户存在性/状态检查，避免无效验证码触发账号状态查询
    const consumeResult = await prisma.smsCode.updateMany({
      where: { id: smsCode.id, used: false },
      data: { used: true },
    });
    if (consumeResult.count === 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "CODE_INVALID",
            message: "验证码错误或已过期",
          },
        },
        { status: 400 }
      );
    }

    // 5. 查找用户（验证码登录不再自动注册，用户必须先通过 /api/auth/register 注册）
    const user = await prisma.user.findUnique({
      where: { phone },
    });

    if (!user) {
      // 记录失败尝试
      await recordLoginAttempt(phone, false, request, "user_not_found", "sms");

      return NextResponse.json(
        {
          success: false,
          error: {
            code: "USER_NOT_FOUND",
            message: "该手机号未注册，请先注册账户",
          },
        },
        { status: 400 }
      );
    }

    // 5.1 检查账号状态
    if (user.status !== "ACTIVE") {
      const statusText =
        user.status === "SUSPENDED"
          ? "已被临时冻结"
          : user.status === "DELETED"
            ? "已注销"
            : "已被永久封禁";
      await recordLoginAttempt(
        phone,
        false,
        request,
        `account_${user.status.toLowerCase()}`,
        "sms"
      );
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ACCOUNT_DISABLED",
            message: `账号${statusText}，请联系客服`,
          },
        },
        { status: 403 }
      );
    }

    // 5.2 密码过期策略：与密码登录入口统一口径，引导短信重置闭环
    if (user.passwordExpiresAt && user.passwordExpiresAt < new Date()) {
      await recordLoginAttempt(phone, false, request, "password_expired", "sms");
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "PASSWORD_EXPIRED",
            message: "密码已过期，请通过“忘记密码”重置后登录",
          },
        },
        { status: 403 }
      );
    }

    // 6. 更新手机验证状态
    if (!user.phoneVerified) {
      await prisma.user.update({
        where: { id: user.id },
        data: { phoneVerified: true },
      });
    }

    // 7. 记录成功登录
    await recordLoginAttempt(phone, true, request, undefined, "sms", user.id);

    // 8. 清除该账户所有类型的失败登录记录（跨类型严格计数，成功登录后全量重置）
    await clearLoginAttempts(phone);

    await recordLoginConsent({
      userId: user.id,
      request,
      ip: clientIP,
      privacyConsent: result.data.privacyConsent,
      termsConsent: result.data.termsConsent,
      marketingConsent: result.data.marketingConsent,
    });

    // 9. 签发 Access Token（短期，8小时）
    const accessToken = await signUserToken({
      id: user.id,
    });

    // 10. 签发 Refresh Token（长期，30天；不再携带明文手机号 claim）
    const refreshToken = await signRefreshToken({
      id: user.id,
    });

    // 11. 保存 Refresh Token 到数据库
    const refreshTokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await saveRefreshToken(
      user.id,
      refreshToken,
      refreshTokenExpiresAt,
      extractDeviceInfo(request)
    );

    // 12. 构建响应
    const consentStatus = await getConsentStatus(user.id);
    const response = NextResponse.json({
      success: true,
      data: {
        user: {
          id: user.id,
          phone: user.phone,
          nickname: user.nickname,
          avatar: user.avatar,
          passwordChangeRequired: user.passwordChangeRequired,
          consentRequired: consentStatus.required,
        },
      },
    });

    // 13. 设置 Cookies
    // Access Token: 8 小时，与 JWT 过期一致
    response.cookies.set(USER_COOKIE_NAME, accessToken, USER_ACCESS_COOKIE_OPTIONS);
    // Refresh Token: 30 天（使用统一配置 USER_REFRESH_COOKIE_OPTIONS）
    response.cookies.set(USER_REFRESH_COOKIE_NAME, refreshToken, USER_REFRESH_COOKIE_OPTIONS);

    return response;
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    if (isInvalidJsonError(error)) return invalidJsonResponse();
    apiConsole.error("[Login] 异常:", error);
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
