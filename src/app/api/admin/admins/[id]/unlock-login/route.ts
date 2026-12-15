import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission, resolveAdminPermissions } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { beginAuditLog, finishAuditLog, finishAuditLogTx } from "@/lib/audit";
import {
  checkAdminLockout,
  clearAdminLoginLockout,
  getRecentAdminFailedIps,
} from "@/lib/admin-lockout";
import { normalizeAdminEmail } from "@/lib/admin-email";
import { clearRateLimit } from "@/lib/ratelimit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/admins/[id]/unlock-login
 * 解除指定管理员的登录防爆破锁定（清除 type=admin 的失败登录记录）。
 */
export const POST = withAuth<NextRequest, { params: Promise<{ id: string }> }, NextResponse>(
  async (request: NextRequest, admin, context) => {
    try {
      if (!validateCSRFToken(request)) return csrfForbiddenResponse();

      if (!hasAdminPermission(admin, "admins:write")) {
        return NextResponse.json(
          { success: false, error: { code: "FORBIDDEN", message: "权限不足：管理员管理" } },
          { status: 403 }
        );
      }

      const rateLimitResponse = await checkAdminRateLimit(request, "admin-unlock-login", admin.id);
      if (rateLimitResponse) return rateLimitResponse;

      const { id } = await context.params;
      if (!validateCUID(id)) return invalidIdResponse();

      const target = await prisma.admin.findFirst({
        where: { id, deletedAt: null },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          status: true,
          permissions: true,
        },
      });
      if (!target) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "管理员不存在" } },
          { status: 404 }
        );
      }

      if (target.role === "owner" && admin.role !== "owner") {
        return NextResponse.json(
          {
            success: false,
            error: { code: "FORBIDDEN", message: "仅超级管理员可解除 owner 账号的登录锁定" },
          },
          { status: 403 }
        );
      }

      if (admin.role !== "owner") {
        const actorScope = new Set(
          resolveAdminPermissions(admin.role, admin.permissionOverrides ?? [])
        );
        const targetScope = resolveAdminPermissions(target.role, target.permissions);
        if (targetScope.some((permission) => !actorScope.has(permission))) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "FORBIDDEN", message: "不能操作权限高于当前账号的管理员" },
            },
            { status: 403 }
          );
        }
      }

      const stepUpResponse = await requireAdminStepUp(request, admin);
      if (stepUpResponse) return stepUpResponse;

      const before = await checkAdminLockout(target.email);
      if (!before.locked) {
        return NextResponse.json({
          success: true,
          data: {
            unlocked: false,
            wasLocked: false,
            clearedAttempts: 0,
            clearedLoginRateLimitBuckets: 0,
            clearedTotpRateLimit: false,
            message: "当前未处于登录锁定状态",
          },
        });
      }

      const failedIps = await getRecentAdminFailedIps(target.email).catch((error) => {
        apiConsole.warn("[AdminAdmins] 查询失败登录 IP 失败:", error);
        return [] as string[];
      });
      const auditId = await beginAuditLog({
        action: "unlock_admin_login",
        targetType: "admin",
        targetId: target.id,
        targetLabel: `${target.name} (${target.email})`,
        detail: {
          targetEmail: target.email,
          targetName: target.name,
          targetRole: target.role,
          targetStatus: target.status,
          wasLocked: before.locked,
          remainingMinutesBefore: before.remainingMinutes,
        },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "step_up",
        sessionJti: admin.jti,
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

      let clearedAttempts = 0;
      try {
        // 清除失败登录记录与成功审计同事务，避免“已解锁但审计缺失/仍 PENDING”
        clearedAttempts = await prisma.$transaction(async (tx) => {
          const count = await clearAdminLoginLockout(target.email, tx);
          await finishAuditLogTx(
            tx,
            auditId,
            "SUCCESS",
            { unlocked: before.locked, clearedAttempts: count },
            target.id
          );
          return count;
        });
      } catch (error) {
        await finishAuditLog(auditId, "FAILURE", { error: "EXCEPTION" });
        throw error;
      }

      let clearedLoginRateLimitBuckets = 0;
      for (const ip of failedIps) {
        try {
          clearedLoginRateLimitBuckets += await clearRateLimit(ip, "admin-login");
        } catch (error) {
          apiConsole.warn("[AdminAdmins] 清除管理员登录 IP 限流失败:", error);
        }
      }
      let clearedTotpRateLimit = false;
      try {
        const cleared = await clearRateLimit(
          `totp:${normalizeAdminEmail(target.email)}`,
          "admin-totp"
        );
        clearedTotpRateLimit = cleared > 0;
      } catch (error) {
        apiConsole.warn("[AdminAdmins] 清除管理员 TOTP 限流失败:", error);
      }

      const unlocked = before.locked;
      const message = unlocked
        ? "已解除登录锁定"
        : clearedAttempts > 0
          ? "已清除登录失败记录"
          : "当前未处于登录锁定状态";
      // 成功审计已在事务内落库；此处补充内存/限流桶清理结果（失败不改变已成功状态）
      await finishAuditLog(auditId, "SUCCESS", {
        unlocked,
        clearedAttempts,
        clearedLoginRateLimitBuckets,
        clearedTotpRateLimit,
      });
      return NextResponse.json({
        success: true,
        data: {
          unlocked,
          wasLocked: before.locked,
          clearedAttempts,
          clearedLoginRateLimitBuckets,
          clearedTotpRateLimit,
          message,
        },
      });
    } catch (error) {
      apiConsole.error("[AdminAdmins] 解除登录锁定异常:", error);
      return NextResponse.json(
        { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
        { status: 500 }
      );
    }
  }
);
