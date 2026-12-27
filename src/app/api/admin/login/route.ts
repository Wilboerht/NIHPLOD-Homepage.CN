import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { hashPassword, passwordSchema, verifyPassword } from "@/lib/password";
import bcrypt from "bcryptjs";
import { signToken } from "@/lib/jwt";
import { AdminLoginSchema } from "@/schemas/api";
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from "@/types/auth";
import { verifyTOTP, decryptTOTPSecret } from "@/lib/totp";
import { consumeAdminBackupCode } from "@/lib/admin-backup-code";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readJsonBody } from "@/lib/request-body";
import { beginAuditLog, createAuditLog, finishAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hashIdentifier, clearLoginAttempts } from "@/lib/auth-security";
import { consumeAccessTokenOnce, removeFromBlacklist } from "@/lib/token-blacklist";
import { checkAdminLockout } from "@/lib/admin-lockout";
import { revokeAllAdminStepUpGrants } from "@/lib/admin-step-up";
import {
  ADMIN_TOTP_SETUP_COOKIE_NAME,
  ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
  consumeAdminTotpRecoveryAndReset,
  isAdminTotpRecoveryCodeFormat,
  signAdminTotpSetupToken,
} from "@/lib/admin-totp-recovery";
import { normalizeAdminEmail } from "@/lib/admin-email";

// 防时序攻击 dummy 哈希（与 password.ts 中 SALT_ROUNDS = 13 保持一致）
// 懒加载生成，避免冷启动延迟，同时保证与真实密码哈希相同的盐轮数
let _dummyHash: string | null = null;
function getDummyHash(): string {
  if (!_dummyHash) {
    _dummyHash = bcrypt.hashSync("__nihplod_dummy_timing_defense__", 13);
  }
  return _dummyHash;
}

function hashEmail(email: string): string {
  // HMAC（LOGIN_ATTEMPT_HMAC_KEY）：与用户侧一致，避免拖库后邮箱被枚举还原
  return hashIdentifier(email);
}

async function recordAdminAttempt(
  email: string,
  success: boolean,
  request: NextRequest
): Promise<void> {
  try {
    const identifier = hashEmail(email);
    await prisma.loginAttempt.create({
      data: {
        identifier,
        type: "admin",
        success,
        ipAddress: getClientIP(request),
        userAgent: request.headers.get("user-agent"),
      },
    });
  } catch (error) {
    // 记录到日志但不阻断登录流程，确保防爆破机制故障时可被察觉
    apiConsole.error("[Login] 记录登录尝试失败:", error);
  }
}

async function auditAdminAuthFailure(
  request: NextRequest,
  email: string,
  reason: string,
  action: "admin_login_failed" | "admin_totp_failed",
  admin?: { id: string; email: string; name: string; role: string } | null
): Promise<void> {
  await createAuditLog({
    action,
    targetType: "admin",
    targetId: admin?.id,
    outcome: "FAILURE",
    actorType: admin ? "ADMIN" : "SYSTEM",
    actorEmail: admin?.email,
    actorName: admin?.name,
    actorRole: admin?.role,
    authMethod: action === "admin_totp_failed" ? "totp" : "password",
    adminId: admin?.id,
    request,
    detail: { email, reason },
  });
}

/**
 * 消费 owner 签发的一次性恢复码。成功时只下发短时 setup cookie，
 * 不建立正常后台会话；恢复码无效时返回 null，由调用方继续走普通错误分支。
 */
async function tryAdminTotpRecovery(
  request: NextRequest,
  admin: { id: string; email: string; name: string; role: string },
  totpCode: string | undefined,
  email: string,
  pendingPasswordHash?: string | null
): Promise<NextResponse | null> {
  if (!totpCode || !isAdminTotpRecoveryCodeFormat(totpCode)) return null;

  const recoveryAuditDetail = { email: admin.email, method: "recovery_code" };
  const recoveryAuditId = await beginAuditLog({
    action: "admin_totp_recovery_used",
    targetType: "admin",
    targetId: admin.id,
    detail: recoveryAuditDetail,
    actorType: "ADMIN",
    actorEmail: admin.email,
    actorName: admin.name,
    actorRole: admin.role,
    authMethod: "recovery_code",
    adminId: admin.id,
    request,
  });
  if (!recoveryAuditId) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝恢复" },
      },
      { status: 503 }
    );
  }

  try {
    const reset = pendingPasswordHash
      ? await consumeAdminTotpRecoveryAndReset(admin.id, totpCode, {
          newPasswordHash: pendingPasswordHash,
        })
      : await consumeAdminTotpRecoveryAndReset(admin.id, totpCode);
    if (!reset) {
      await finishAuditLog(recoveryAuditId, "FAILURE", {
        ...recoveryAuditDetail,
        reason: "recovery_code_rejected",
      });
      return null;
    }

    await revokeAllAdminStepUpGrants(admin.id).catch((err) =>
      apiConsole.warn("[AdminLogin] 恢复后清理 step-up 失败:", err)
    );
    const setupToken = await signAdminTotpSetupToken({
      adminId: admin.id,
      tokenVersion: reset.tokenVersion,
    });

    await clearLoginAttempts(email, "admin");
    await recordAdminAttempt(email, true, request);
    await finishAuditLog(recoveryAuditId, "SUCCESS", recoveryAuditDetail);

    const recoveryResponse = NextResponse.json({
      success: true,
      data: {
        totpSetupRequired: true,
        totpSetupMode: "recovery",
        ...(pendingPasswordHash ? { passwordChanged: true } : {}),
        user: {
          id: admin.id,
          email: admin.email,
          name: admin.name,
          role: admin.role,
        },
      },
    });
    recoveryResponse.cookies.set(
      ADMIN_TOTP_SETUP_COOKIE_NAME,
      setupToken,
      ADMIN_TOTP_SETUP_COOKIE_OPTIONS
    );
    // 清掉旧会话 Cookie，避免 proxy 依据旧签名 token 把恢复页重定向回 /admin
    recoveryResponse.cookies.set(AUTH_COOKIE_NAME, "", { ...COOKIE_OPTIONS, maxAge: 0 });
    recoveryResponse.headers.set("Cache-Control", "no-store, private");
    recoveryResponse.headers.set("Pragma", "no-cache");
    return recoveryResponse;
  } catch (err) {
    await finishAuditLog(recoveryAuditId, "FAILURE", {
      ...recoveryAuditDetail,
      reason: "recovery_failed",
    });
    throw err;
  }
}

// POST /api/admin/login - 管理员登录
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    // 0. CSRF 保护：校验 Origin / Referer 头（支持多域名、多协议）
    const origin = request.headers.get("origin");
    const referer = request.headers.get("referer");
    const appUrl =
      process.env.NEXT_PUBLIC_APP_URL ||
      (process.env.NODE_ENV === "production" ? "" : "http://localhost:3000");
    if (!appUrl) {
      apiConsole.error("[AdminLogin] 缺少 NEXT_PUBLIC_APP_URL，拒绝登录");
      return NextResponse.json(
        { success: false, error: { code: "SERVER_ERROR", message: "服务配置错误" } },
        { status: 500 }
      );
    }
    // 官方主域始终允许，避免环境变量缺失/测试环境误配导致自有域名被拒
    const allowedHostnames = new Set([new URL(appUrl).hostname, "nihplod.cn", "www.nihplod.cn"]);
    // 额外允许的 hostname（通过环境变量逗号分隔）
    const extraHosts = process.env.APP_ALLOWED_HOSTS;
    if (extraHosts) {
      extraHosts
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean)
        .forEach((h) => allowedHostnames.add(h));
    }

    const checkUrl = (urlStr: string | null): boolean => {
      if (!urlStr) return false;
      try {
        const parsed = new URL(urlStr);
        return allowedHostnames.has(parsed.hostname);
      } catch {
        return false;
      }
    };

    const isValidOrigin = checkUrl(origin);
    const isValidReferer = checkUrl(referer);
    if (!isValidOrigin && !isValidReferer) {
      return NextResponse.json(
        { success: false, error: { code: "CSRF_DETECTED", message: "请求来源不合法" } },
        { status: 403 }
      );
    }

    // 0.1 CSRF Token 校验（纵深防御，与 Origin/Referer 互补）
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    // 1. IP 级速率限制（管理后台专用桶，避免与 C 端 login 共享被用户爆破影响）
    // 必须在读取 body 之前执行，避免超大请求体先被完整缓冲。
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "admin-login");
    if (!limitResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "RATE_LIMITED",
            message: "登录尝试过于频繁，请稍后再试",
          },
        },
        { status: 429 }
      );
    }

    // 2. 读取 body（有硬上限）
    let body: unknown;
    try {
      body = await readJsonBody(request, BODY_LIMITS.authJson);
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      return NextResponse.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "请求数据格式错误" } },
        { status: 400 }
      );
    }

    // 3. 验证请求数据格式
    const result = AdminLoginSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "请求数据格式错误",
            details: result.error.issues,
          },
        },
        { status: 400 }
      );
    }

    const { password, totpCode, newPassword } = result.data;
    const email = normalizeAdminEmail(result.data.email);

    // 4. 账户级防爆破检查 + 密码校验 + 失败记录在同一账号级事务锁内完成，
    // 防止并发请求同时读到未达阈值后并行爆破。
    const loginAttemptResult = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`admin_login:${hashEmail(email)}`})::bigint)`;

        const lockout = await checkAdminLockout(email, tx);
        if (lockout.locked) {
          return { status: "locked" as const, lockout };
        }

        // 查找管理员：优先规范化邮箱精确匹配；若命中禁用/软删旧行，继续寻找同名 ACTIVE 账号。
        let candidate = await tx.admin.findUnique({
          where: { email },
        });
        if (
          (!candidate || candidate.status !== "ACTIVE" || candidate.deletedAt !== null) &&
          typeof tx.admin.findFirst === "function"
        ) {
          const active = await tx.admin.findFirst({
            where: {
              email: { equals: email, mode: "insensitive" },
              status: "ACTIVE",
              deletedAt: null,
            },
            orderBy: { createdAt: "desc" },
          });
          if (active) candidate = active;
        }
        if (!candidate && typeof tx.admin.findFirst === "function") {
          candidate = await tx.admin.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
            orderBy: { createdAt: "desc" },
          });
        }

        const adminDisabled = Boolean(
          candidate && (candidate.status !== "ACTIVE" || candidate.deletedAt !== null)
        );
        const targetHash = candidate && !adminDisabled ? candidate.password : getDummyHash();
        const isPasswordValid = await verifyPassword(password, targetHash);

        if (!candidate || adminDisabled || !isPasswordValid) {
          try {
            await tx.loginAttempt.create({
              data: {
                identifier: hashEmail(email),
                type: "admin",
                success: false,
                ipAddress: ip,
                userAgent: request.headers.get("user-agent"),
              },
            });
          } catch (error) {
            apiConsole.error("[Login] 记录登录尝试失败:", error);
          }
          return {
            status: "invalid" as const,
            admin: candidate,
            adminDisabled,
          };
        }

        return { status: "ok" as const, admin: candidate };
      },
      { maxWait: 5000, timeout: 15000 }
    );

    if (loginAttemptResult.status === "locked") {
      const lockout = loginAttemptResult.lockout;
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ACCOUNT_LOCKED",
            message: `账户已锁定，请 ${lockout.remainingMinutes} 分钟后再试；也可联系其他管理员在「管理员管理」中解除锁定，解除后请刷新登录页重试`,
          },
        },
        { status: 429 }
      );
    }

    if (loginAttemptResult.status === "invalid") {
      await auditAdminAuthFailure(
        request,
        email,
        loginAttemptResult.adminDisabled ? "account_disabled" : "invalid_credentials",
        "admin_login_failed",
        loginAttemptResult.admin
      );
      if (loginAttemptResult.admin && loginAttemptResult.adminDisabled) {
        apiConsole.warn(
          `[AdminLogin] 已禁用/已删除账号尝试登录: adminId=${loginAttemptResult.admin.id}`
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_CREDENTIALS", message: "邮箱或密码错误" },
        },
        { status: 401 }
      );
    }

    let admin = loginAttemptResult.admin;

    // 3.4 首次登录/管理员重置密码后的强制改密：暂存新密码哈希，
    // 必须在完成二次验证后再原子落库，避免未通过 MFA 就修改凭证。
    let passwordChangedInLogin = false;
    let pendingPasswordHash: string | null = null;
    let pendingPasswordTokenVersion: number | null = null;

    const auditPasswordChangedInLogin = async () => {
      await createAuditLog({
        action: "update_admin",
        targetType: "admin",
        targetId: admin.id,
        targetLabel: `${admin.name} (${admin.email})`,
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "password",
        detail: {
          action: "password_changed",
          stage: "login_password_change",
          passwordChanged: true,
          tokensRevoked: true,
        },
        adminId: admin.id,
        request,
      });
    };

    const commitPendingPasswordChange = async (): Promise<NextResponse | null> => {
      const nextPasswordHash = pendingPasswordHash;
      if (!nextPasswordHash) return null;
      const currentAdminId = admin.id;
      const currentTokenVersion = pendingPasswordTokenVersion ?? admin.tokenVersion ?? 0;
      let nextTokenVersion: number;
      try {
        nextTokenVersion = await prisma.$transaction(async (tx) => {
          const updated = await tx.admin.updateMany({
            where: {
              id: currentAdminId,
              status: "ACTIVE",
              deletedAt: null,
              tokenVersion: currentTokenVersion,
              mustChangePassword: true,
            },
            data: {
              password: nextPasswordHash,
              mustChangePassword: false,
              tokenVersion: { increment: 1 },
            },
          });
          if (updated.count !== 1) throw new Error("ADMIN_STATE_CHANGED");
          const fresh = await tx.admin.findUnique({
            where: { id: currentAdminId },
            select: { tokenVersion: true },
          });
          if (!fresh) throw new Error("ADMIN_STATE_CHANGED");
          return fresh.tokenVersion;
        });
      } catch (error) {
        if (error instanceof Error && error.message === "ADMIN_STATE_CHANGED") {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "ADMIN_STATE_CHANGED",
                message: "账号安全状态已变更，请重新登录后重试",
              },
              data: { passwordChangeRequired: true },
            },
            { status: 409, headers: { "Cache-Control": "no-store, private" } }
          );
        }
        throw error;
      }
      admin = {
        ...admin,
        password: nextPasswordHash,
        mustChangePassword: false,
        tokenVersion: nextTokenVersion,
      };
      pendingPasswordHash = null;
      passwordChangedInLogin = true;
      await auditPasswordChangedInLogin();
      return null;
    };

    const finalizeRecoveryResponse = async (
      recoveryResponse: NextResponse
    ): Promise<NextResponse> => {
      if (recoveryResponse.status === 200 && pendingPasswordHash) {
        pendingPasswordHash = null;
        passwordChangedInLogin = true;
        admin = { ...admin, mustChangePassword: false };
        await auditPasswordChangedInLogin();
      }
      return recoveryResponse;
    };

    if (admin.mustChangePassword === true) {
      if (!newPassword) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "PASSWORD_CHANGE_REQUIRED",
              message: "首次登录或密码被重置后必须先修改初始密码",
            },
            data: { passwordChangeRequired: true },
          },
          { status: 428, headers: { "Cache-Control": "no-store, private" } }
        );
      }
      const passwordCheck = passwordSchema.safeParse(newPassword);
      if (!passwordCheck.success) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "PASSWORD_CHANGE_INVALID",
              message: passwordCheck.error.issues[0]?.message || "新密码不符合安全要求",
            },
            data: { passwordChangeRequired: true },
          },
          { status: 400, headers: { "Cache-Control": "no-store, private" } }
        );
      }
      if (await verifyPassword(newPassword, admin.password)) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "PASSWORD_REUSE",
              message: "新密码不能与当前初始密码相同",
            },
            data: { passwordChangeRequired: true },
          },
          { status: 400, headers: { "Cache-Control": "no-store, private" } }
        );
      }
      pendingPasswordHash = await hashPassword(newPassword);
      pendingPasswordTokenVersion = admin.tokenVersion ?? 0;
    }

    // 3.5 TOTP 二次验证
    // 恢复码已消费但尚未重新绑定时，只允许继续用恢复码进入绑定流程，
    // 绝不能仅凭密码建立正常后台会话。
    if (admin.totpResetRequired) {
      const recoveryLimit = await rateLimit(`totp:${email}`, "admin-totp");
      if (!recoveryLimit.success) {
        await auditAdminAuthFailure(
          request,
          email,
          "totp_rate_limited",
          "admin_totp_failed",
          admin
        );
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "TOTP_RATE_LIMITED",
              message: "二次验证尝试过于频繁，请 5 分钟后再试",
            },
            data: { totpRequired: true, recoveryRequired: true },
          },
          { status: 429 }
        );
      }

      const recoveryResponse = await tryAdminTotpRecovery(
        request,
        admin,
        totpCode,
        email,
        pendingPasswordHash
      );
      if (recoveryResponse) return finalizeRecoveryResponse(recoveryResponse);

      await auditAdminAuthFailure(request, email, "recovery_required", "admin_totp_failed", admin);
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "TOTP_RECOVERY_REQUIRED",
            message: "请使用管理员签发的恢复码完成二次验证重新绑定",
          },
          data: {
            totpRequired: true,
            recoveryRequired: true,
            ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
          },
        },
        { status: 401 }
      );
    }

    if (!admin.totpEnabled) {
      const commitError = await commitPendingPasswordChange();
      if (commitError) return commitError;

      const setupToken = await signAdminTotpSetupToken({
        adminId: admin.id,
        tokenVersion: admin.tokenVersion ?? 0,
        purpose: "enroll",
      });

      await createAuditLog({
        action: "admin_login",
        targetType: "admin",
        targetId: admin.id,
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "password",
        detail: { email: admin.email, stage: "totp_enroll_required" },
        adminId: admin.id,
        request,
      }).catch((err) => apiConsole.warn("[AdminLogin] 记录 TOTP 注册审计失败:", err));

      const response = NextResponse.json({
        success: true,
        data: {
          totpSetupRequired: true,
          totpSetupMode: "enroll",
          ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
          user: {
            id: admin.id,
            email: admin.email,
            name: admin.name,
            role: admin.role,
          },
        },
      });
      response.cookies.set(
        ADMIN_TOTP_SETUP_COOKIE_NAME,
        setupToken,
        ADMIN_TOTP_SETUP_COOKIE_OPTIONS
      );
      response.cookies.set(AUTH_COOKIE_NAME, "", { ...COOKIE_OPTIONS, maxAge: 0 });
      response.headers.set("Cache-Control", "no-store, private");
      return response;
    }

    if (admin.totpEnabled) {
      // fail-closed：已启用 TOTP 但密钥缺失（迁移/人工清理异常）时禁止登录，
      // 绝不能静默跳过二次验证（与资金操作 requireMoneyOperationTotp 口径一致）
      if (!admin.totpSecret) {
        // 已启用 TOTP 但密钥缺失（历史/迁移异常）：密码正确时仍允许用 owner 签发的恢复码
        // 进入重绑流程，避免管理员恢复码无法使用的死锁。不得仅凭密码建立会话。
        if (!totpCode) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "TOTP_REQUIRED",
                message: "二次验证配置异常，请输入管理员签发的恢复码",
              },
              data: {
                totpRequired: true,
                recoveryRequired: true,
                ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
              },
            },
            { status: 401 }
          );
        }
        if (isAdminTotpRecoveryCodeFormat(totpCode)) {
          const totpLimit = await rateLimit(`totp:${email}`, "admin-totp");
          if (!totpLimit.success) {
            await auditAdminAuthFailure(
              request,
              email,
              "totp_rate_limited",
              "admin_totp_failed",
              admin
            );
            return NextResponse.json(
              {
                success: false,
                error: {
                  code: "TOTP_RATE_LIMITED",
                  message: "二次验证尝试过于频繁，请 5 分钟后再试",
                },
                data: {
                  totpRequired: true,
                  recoveryRequired: true,
                  ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
                },
              },
              { status: 429 }
            );
          }
          const recoveryResponse = await tryAdminTotpRecovery(
            request,
            admin,
            totpCode,
            email,
            pendingPasswordHash
          );
          if (recoveryResponse) return finalizeRecoveryResponse(recoveryResponse);
          return NextResponse.json(
            {
              success: false,
              error: { code: "TOTP_INVALID", message: "恢复码无效或已过期" },
              data: {
                totpRequired: true,
                recoveryRequired: true,
                ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
              },
            },
            { status: 401 }
          );
        }
        apiConsole.error(`[AdminLogin] 管理员 ${admin.id} 已启用 TOTP 但密钥缺失，拒绝登录`);
        await auditAdminAuthFailure(
          request,
          email,
          "totp_misconfigured",
          "admin_totp_failed",
          admin
        );
        await recordAdminAttempt(email, false, request);
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "TOTP_MISCONFIGURED",
              message: "二次验证配置异常，请联系超级管理员重置二次验证",
            },
            data: passwordChangedInLogin ? { passwordChanged: true } : undefined,
          },
          { status: 500 }
        );
      }
      if (!totpCode || totpCode.length < 6) {
        // 不计入密码锁定计数器：验证器时钟漂移/备用码丢失不应导致账号被锁，
        // TOTP 暴力破解由上方 admin-totp 专用桶限流承担。
        return NextResponse.json(
          {
            success: false,
            error: { code: "TOTP_REQUIRED", message: "请输入二次验证码" },
            data: {
              totpRequired: true,
              ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
            },
          },
          { status: 401 }
        );
      }

      // TOTP 专用速率限制：防止暴力猜测 6 位验证码
      const totpLimit = await rateLimit(`totp:${email}`, "admin-totp");
      if (!totpLimit.success) {
        await auditAdminAuthFailure(
          request,
          email,
          "totp_rate_limited",
          "admin_totp_failed",
          admin
        );
        return NextResponse.json(
          {
            success: false,
            error: { code: "TOTP_RATE_LIMITED", message: "二次验证尝试过于频繁，请 5 分钟后再试" },
            data: {
              totpRequired: true,
              ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
            },
          },
          { status: 429 }
        );
      }

      let totpValid = false;
      try {
        const secret = decryptTOTPSecret(admin.totpSecret);
        totpValid = verifyTOTP(totpCode, secret);
        if (totpValid) {
          // 一次性：原子消费（唯一约束插入，冲突即重放），消除 check-then-set 的 TOCTOU
          // 窗口——两个并发请求不再能用同一验证码双双通过；存储故障时 fail-closed 拒绝
          const replayKey = `totp:${admin.id}:${totpCode}`;
          if (!(await consumeAccessTokenOnce(replayKey))) {
            apiConsole.warn("[AdminLogin] 检测到 TOTP 重放或存储不可用:", admin.id);
            totpValid = false;
          }
        }
      } catch (err) {
        apiConsole.error("[AdminLogin] TOTP解密失败:", err);
        totpValid = false;
      }

      // 尝试备用码：CAS 原子消费，并发请求不能复用同一码
      if (!totpValid && admin.totpBackupCodes) {
        try {
          const consumed = await consumeAdminBackupCode(admin.id, totpCode, admin.totpBackupCodes);
          if (consumed.ok) {
            totpValid = true;
          } else if (consumed.reason === "conflict") {
            apiConsole.warn("[AdminLogin] 备用码已被并发消费:", admin.id);
          }
        } catch (err) {
          apiConsole.warn("[AdminLogin] 备用码消费失败（fail-closed）:", err);
        }
      }

      // 尝试 owner 签发的一次性恢复码：成功时进入重新绑定流程
      if (!totpValid) {
        const recoveryResponse = await tryAdminTotpRecovery(
          request,
          admin,
          totpCode,
          email,
          pendingPasswordHash
        );
        if (recoveryResponse) return finalizeRecoveryResponse(recoveryResponse);
      }

      if (!totpValid) {
        // 同上：TOTP/备用码错误不占用密码锁定配额，仅由 admin-totp 桶限流
        await auditAdminAuthFailure(request, email, "totp_invalid", "admin_totp_failed", admin);
        return NextResponse.json(
          {
            success: false,
            error: { code: "TOTP_INVALID", message: "二次验证码错误" },
            data: {
              totpRequired: true,
              ...(passwordChangedInLogin ? { passwordChanged: true } : {}),
            },
          },
          { status: 401 }
        );
      }
    }

    const pendingCommitError = await commitPendingPasswordChange();
    if (pendingCommitError) return pendingCommitError;

    // 登录成功
    // 清除该账号的历史失败计数：锁定期内成功登录后不应再被旧失败记录拖入锁定，
    // 同时清除历史用户级黑名单（旧版改密/改角色逻辑可能留下 24h 记录），
    // 新会话是否有效由 Admin.tokenVersion 校验，不依赖用户级黑名单。
    await clearLoginAttempts(email, "admin");
    await removeFromBlacklist(admin.id).catch((err) =>
      apiConsole.warn("[AdminLogin] 清除历史黑名单失败（不影响登录）:", err)
    );

    // 记录成功登录尝试（用于审计和安全监控）
    await recordAdminAttempt(email, true, request);
    try {
      await prisma.admin.update({
        where: { id: admin.id },
        data: { lastLoginAt: new Date() },
      });
    } catch (err) {
      apiConsole.warn("[AdminLogin] 更新最近登录时间失败:", err);
    }

    // 生成 JWT token（过期时间与 Cookie maxAge 保持一致）
    const token = await signToken({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      ver: admin.tokenVersion ?? 0,
    });

    const response = NextResponse.json({
      success: true,
      data: {
        user: {
          id: admin.id,
          email: admin.email,
          name: admin.name,
          role: admin.role,
        },
      },
    });

    // 设置 HttpOnly Cookie
    // 注意：绝不记录 token 内容（含前缀），防止认证凭据泄露到日志
    response.cookies.set(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);

    // 记录登录审计日志
    await createAuditLog({
      action: "admin_login",
      targetType: "admin",
      targetId: admin.id,
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: admin.totpEnabled ? "totp" : "password",
      detail: { email: admin.email, role: admin.role },
      adminId: admin.id,
      request,
    });

    return response;
  } catch (error) {
    apiConsole.error("登录失败:", error);
    return NextResponse.json(
      {
        success: false,
        error: { code: "LOGIN_ERROR", message: "登录失败，请稍后重试" },
      },
      { status: 500 }
    );
  }
}
