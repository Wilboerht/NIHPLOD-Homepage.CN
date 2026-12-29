/**
 * 重置密码 API
 * POST /api/auth/reset-password
 * 通过短信验证码重置密码（忘记密码场景）
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { passwordSchema } from "@/lib/password";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { maskPhone } from "@/lib/mask-phone";
import { logAuthEvent } from "@/lib/auth-logger";
import { getClientIP } from "@/lib/client-ip";
import { rateLimit, getClientIP as getRateLimitClientIP } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  invalidJsonResponse,
  isBodyTooLargeError,
  isInvalidJsonError,
  payloadTooLargeResponse,
  readJsonBody,
} from "@/lib/request-body";
import { recordLoginAttempt, clearLoginAttempts } from "@/lib/auth-security";
import { checkUserStatus } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { verifySmsCodeWithLimit, SMS_CODE_MAX_ATTEMPTS } from "@/lib/sms";
import { enqueueSecuritySmsNotification } from "@/lib/security-notify";
import { updateUserPassword, checkPasswordHistory } from "@/lib/password-policy";
import {
  enqueueBackchannelLogoutForActiveSessions,
  scheduleBackchannelRedelivery,
} from "@/lib/backchannel-logout";

// 请求参数验证
const resetPasswordSchema = z
  .object({
    phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号"),
    code: z.string().regex(/^\d{6}$/, "验证码为6位数字"),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "两次密码不一致",
    path: ["confirmPassword"],
  });

// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  // IP 速率限制：必须在 CSRF 检查之前，防止攻击者通过不带 CSRF token 的请求绕过限流
  const ip = getClientIP(request);
  const ipLimit = await rateLimit(ip, "reset-password", {
    maxRequests: 5,
    windowMs: 15 * 60 * 1000,
  });
  if (!ipLimit.success) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "RATE_LIMITED", message: "请求过于频繁，请 15 分钟后再试" },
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
    const result = resetPasswordSchema.safeParse(body);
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

    const { phone, code, password } = result.data;

    // 1. 账户级防爆破检查
    // 注意：不再使用「登录失败锁定」作为本端点的前置门禁——登录锁定不应阻塞
    // 账号找回通道（否则攻击者可每 15 分钟发 5 次错误密码，持续 DoS 受害者重置密码）。
    // 本端点自身的防爆破由：IP 限流（5 次/15 分钟）+ 单验证码 5 次尝试上限 + 60 秒发送间隔承担。

    // 验证验证码
    // attempts 上限兜底：达到 SMS_CODE_MAX_ATTEMPTS 的码视同无效（正常已被作废标记 used）
    const smsCode = await prisma.smsCode.findFirst({
      where: {
        phone,
        type: "reset",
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
          `[ResetPassword] IP 不匹配: 发送IP=${smsCode.ipAddress}, 校验IP=${verifyIp}, 手机=${maskPhone(phone)}`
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

    if (!(await verifySmsCodeWithLimit(phone, code, "reset", smsCode.id))) {
      // 验证码类失败不写入 LoginAttempt（不计入账户锁定池，与 register 口径一致）：
      // 防止攻击者无需验证码即可通过连发错误验证码锁定受害者账号（锁号 DoS）
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "CODE_INVALID",
            message: "验证码错误",
          },
        },
        { status: 400 }
      );
    }

    // 原子核销验证码前的前置校验（有效验证码本身已隐含号码已注册，此后不再构成枚举泄露）：
    // 用户存在性、账号状态、密码历史任一失败都不烧码，用户修正后可直接用原码重试，
    // 不必等 60 秒重发验证码（历史密码命中是用户体验最差的一条路径）

    // 查找用户
    const user = await prisma.user.findUnique({
      where: { phone },
      select: { id: true, phone: true, status: true },
    });

    if (!user) {
      // 使用通用错误，避免泄露手机号是否注册
      await recordLoginAttempt(phone, false, request, "user_not_found", "sms");
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "RESET_FAILED",
            message: "重置失败，请检查手机号和验证码",
          },
        },
        { status: 400 }
      );
    }

    // 校验账号状态
    const statusCheck = await checkUserStatus(user.id);
    if (!statusCheck.valid) {
      await recordLoginAttempt(phone, false, request, "account_disabled", "sms");
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ACCOUNT_DISABLED",
            message: statusCheck.reason,
          },
        },
        { status: 403 }
      );
    }

    // 密码历史检查（核销之前）：命中最近使用过的密码时不消耗验证码
    if (await checkPasswordHistory(user.id, password)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "PASSWORD_HISTORY_REUSED",
            message: "新密码不能是最近使用过的密码",
          },
        },
        { status: 400 }
      );
    }

    // 原子核销验证码（updateMany + used:false 防止并发重用）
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

    // 重置密码（历史检查已在核销前完成，跳过二次检查）
    const updateResult = await updateUserPassword(user.id, password, { skipHistoryCheck: true });
    if (!updateResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: updateResult.errorCode,
            message: updateResult.errorMessage,
          },
        },
        { status: 400 }
      );
    }

    // 旧 access token 即时失效：由 updateUserPassword 写入的 passwordChangedAt 实现
    //（verifyUserToken 比对 token iat < passwordChangedAt 即拒绝）。
    // 不再使用 user 级黑名单：那会连受害者本人重新登录后签发的新 token 一并封锁 15 分钟。

    // 先查询并通知仍活跃的 OAuth 会话：事务撤销后无法再取到 sid（需在撤销前入队 backchannel）
    const activeOAuthSessions = await prisma.oAuthSession.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { clientId: true },
    });
    if (activeOAuthSessions.length > 0) {
      await enqueueBackchannelLogoutForActiveSessions({ userId: user.id, omitSid: true }).catch(
        (err) => {
          apiConsole.warn("[ResetPassword] backchannel 入队失败:", err);
        }
      );
    }

    // 密码重置后撤销所有 session，在事务中完成保证一致性
    await prisma.$transaction(async (tx) => {
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "credential_change" },
      });

      const sessions = await tx.oAuthSession.findMany({
        where: { userId: user.id, revokedAt: null },
        select: { clientId: true },
      });
      if (sessions.length > 0) {
        await tx.oAuthSession.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.refreshToken.updateMany({
          where: { userId: user.id, clientId: { not: null }, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "credential_change" },
        });
      }
    });

    if (activeOAuthSessions.length > 0) {
      scheduleBackchannelRedelivery();
    }

    // 清除所有类型的失败记录（短信 + 密码）
    await clearLoginAttempts(phone);

    // 向用户发送安全通知：密码已被重置（Outbox 入队，worker 发送并支持失败重试）
    enqueueSecuritySmsNotification({
      kind: "password_changed",
      phone,
      userId: user.id,
      reference: `${user.id}:${Date.now()}`,
    }).catch((err) => {
      apiConsole.error("[ResetPassword] 安全通知入队失败:", err);
    });

    logAuthEvent("user_reset_password", {
      userId: user.id,
      identifier: user.phone,
      success: true,
      ip: getClientIP(request),
    });

    return NextResponse.json({
      success: true,
      data: { message: "密码重置成功，请使用新密码登录" },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    if (isInvalidJsonError(error)) return invalidJsonResponse();
    apiConsole.error("[ResetPassword] 异常:", error);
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
