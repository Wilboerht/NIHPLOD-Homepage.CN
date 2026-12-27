/**
 * 管理端重置用户密码 API（仅超级管理员）
 * POST /api/admin/users/[id]/reset-password - 生成一次性临时密码并强制下线全部会话
 *
 * 安全约束：
 * - 资金/安全敏感操作：须通过二次验证（TOTP 或备用码，requireMoneyOperationTotp）
 * - 临时密码仅本次响应返回一次，数据库仅存 bcrypt 哈希
 * - 重置后撤销全部 Refresh Token + OAuth 会话 + backchannel logout；
 *   旧 access token 通过 passwordChangedAt/credential cutoff 失效（不再写 user 级黑名单）
 * - 重置成功后向被重置用户手机号发送安全提醒短信（fail-soft，不阻断主流程）
 * - 操作写入审计（user_password_reset）
 */
import { NextRequest, NextResponse } from "next/server";
import { readJsonBodyCappedOrDefault } from "@/lib/request-body";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { updateUserPassword } from "@/lib/password-policy";
import { validatePasswordStrength } from "@/lib/password";
import { randomInt } from "@/lib/random";
import { sendBackchannelLogout } from "@/lib/backchannel-logout";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { maskPhone } from "@/lib/mask-phone";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { enqueueSecuritySmsNotification } from "@/lib/security-notify";

export const dynamic = "force-dynamic";

const resetPasswordSchema = z.object({
  // 资金/安全类操作二次验证码（TOTP 或备用码）
  totpCode: z.string().max(20).optional(),
});

const PASSWORD_SETS = {
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
  lower: "abcdefghijkmnpqrstuvwxyz",
  digits: "23456789",
  symbols: "!@#$%^&*",
};

/** 生成 16 位临时密码（大写/小写/数字/符号各至少一位，满足密码策略） */
function generateTempPassword(length = 16): string {
  const all =
    PASSWORD_SETS.upper + PASSWORD_SETS.lower + PASSWORD_SETS.digits + PASSWORD_SETS.symbols;
  const pick = (set: string) => set[randomInt(0, set.length)];
  const chars = [
    pick(PASSWORD_SETS.upper),
    pick(PASSWORD_SETS.lower),
    pick(PASSWORD_SETS.digits),
    pick(PASSWORD_SETS.symbols),
  ];
  while (chars.length < length) chars.push(pick(all));
  // Fisher-Yates 洗牌，避免前四位固定字符类型
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "users:security:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：重置用户密码" } },
        { status: 403 }
      );
    }
    // 密码重置可直接接管用户账号，与手机号换绑/合并同级，仅允许 owner 直接执行
    if (admin.role !== "owner") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "OWNER_ONLY", message: "重置用户密码仅限主管理员执行" },
        },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "user:reset-password");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    // 请求体可选（历史客户端不带 body），但携带时必须通过 schema 校验
    const body = await readJsonBodyCappedOrDefault<Record<string, unknown>>(request, {});
    const parsed = resetPasswordSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数错误" } },
        { status: 400 }
      );
    }

    // 安全敏感操作：始终要求 step-up（不受 ADMIN_TOTP_ENFORCE 资金开关影响）
    const totpResponse = await requireAdminStepUp(request, admin);
    if (totpResponse) return totpResponse;

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, phone: true, status: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }
    if (user.status === "DELETED") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "USER_DELETED", message: "该用户已注销，不能重置密码" },
        },
        { status: 409 }
      );
    }

    const tempPassword = generateTempPassword();
    const strength = validatePasswordStrength(tempPassword);
    if (!strength.valid) {
      // 理论上不可达（随机生成必满足策略），防御性兜底避免写入弱密码
      return NextResponse.json(
        { success: false, error: { code: "INTERNAL_ERROR", message: "临时密码生成失败" } },
        { status: 500 }
      );
    }

    const auditId = await beginAuditLog({
      action: "user_password_reset",
      targetType: "user",
      targetId: user.id,
      detail: { phone: maskPhone(user.phone) },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "step_up",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    // 密码更新与会话撤销必须原子：撤销失败时回滚密码，避免“密码已改但旧会话仍可用”。
    let revokedOAuthSessions = 0;
    let sessionsToNotify: { clientId: string; sessionId: string }[] = [];
    let updated: Awaited<ReturnType<typeof updateUserPassword>>;
    try {
      const committed = await prisma.$transaction(async (tx) => {
        const result = await updateUserPassword(user.id, tempPassword, {
          skipHistoryCheck: true,
          temporary: true,
          tx,
        });
        if (!result.success) {
          return { result, revoked: 0, activeSessions: [] as typeof sessionsToNotify };
        }

        await tx.refreshToken.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date(), revokedReason: "credential_change" },
        });
        // 不写 user 级黑名单：passwordChangedAt 已使旧 access token 失效，
        // 而 user 级黑名单会同时拦截用户用临时密码新登录签发的 token（历史 8h 锁死问题）。
        // OAuth access token 的失效由 verifyOAuthAccessToken 的 credential cutoff + session 撤销共同保证。
        const activeSessions = await tx.oAuthSession.findMany({
          where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
          select: { clientId: true, sessionId: true },
        });
        const revoked = await tx.oAuthSession.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return { result, revoked: revoked.count, activeSessions };
      });
      updated = committed.result;
      revokedOAuthSessions = committed.revoked;
      sessionsToNotify = committed.activeSessions;
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "PASSWORD_OR_SESSION_REVOKE_FAILED" });
      throw error;
    }
    if (!updated.success) {
      await finishAuditLog(auditId, "FAILURE", {
        code: updated.errorCode ?? "INTERNAL_ERROR",
      });
      return NextResponse.json(
        {
          success: false,
          error: {
            code: updated.errorCode ?? "INTERNAL_ERROR",
            message: updated.errorMessage ?? "重置失败",
          },
        },
        { status: 500 }
      );
    }

    // 外部 backchannel 通知在事务提交后执行；失败只记录告警（DB 会话已撤销）。
    if (sessionsToNotify.length > 0) {
      const clientIds = [...new Set(sessionsToNotify.map((session) => session.clientId))];
      const sids: Record<string, string> = {};
      for (const session of sessionsToNotify) {
        if (!sids[session.clientId]) sids[session.clientId] = session.sessionId;
      }
      await sendBackchannelLogout(user.id, clientIds, {
        includeInactive: true,
        sids,
      }).catch((err) => {
        apiConsole.warn("[AdminResetPassword] backchannel 通知失败:", err);
      });
    }

    await finishAuditLog(auditId, "SUCCESS", {
      phone: maskPhone(user.phone),
      revokedOAuthSessions,
    });

    // 安全提醒短信（Outbox 入队，worker 发送 + 失败重试；入队失败仅记日志，不影响重置结果）
    enqueueSecuritySmsNotification({
      kind: "admin_password_reset",
      phone: user.phone,
      userId: user.id,
      reference: `${user.id}:${auditId}`,
    }).catch((err) => {
      apiConsole.error("[AdminResetPassword] 安全通知入队失败:", err);
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          tempPassword,
          message: "密码已重置，临时密码仅显示一次，请通过安全渠道告知用户",
        },
      },
      { headers: { "Cache-Control": "no-store, private", Pragma: "no-cache" } }
    );
  } catch (error) {
    apiConsole.error("[AdminResetPassword] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
