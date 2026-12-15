import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission, resolveAdminPermissions } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { checkAdminLockout, clearAdminLoginLockout } from "@/lib/admin-lockout";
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

      const rateLimitResponse = await checkAdminRateLimit(request, "admin-unlock-login");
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
      const auditId = await beginAuditLog({
        action: "unlock_admin_login",
        targetType: "admin",
        targetId: target.id,
        detail: {
          targetEmail: target.email,
          targetName: target.name,
          wasLocked: before.locked,
          remainingMinutes: before.remainingMinutes,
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

      try {
        const clearedAttempts = await clearAdminLoginLockout(target.email);
        const unlocked = before.locked;
        const message = unlocked
          ? "已解除登录锁定"
          : clearedAttempts > 0
            ? "已清除登录失败记录"
            : "当前未处于登录锁定状态";
        await finishAuditLog(auditId, "SUCCESS", {
          wasLocked: before.locked,
          clearedAttempts,
        });
        return NextResponse.json({
          success: true,
          data: {
            unlocked,
            wasLocked: before.locked,
            clearedAttempts,
            message,
          },
        });
      } catch (error) {
        await finishAuditLog(auditId, "FAILURE", { error: "EXCEPTION" });
        throw error;
      }
    } catch (error) {
      apiConsole.error("[AdminAdmins] 解除登录锁定异常:", error);
      return NextResponse.json(
        { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
        { status: 500 }
      );
    }
  }
);
