import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hashPassword, passwordSchema } from "@/lib/password";
import { beginAuditLog, finishAuditLog, finishAuditLogTx } from "@/lib/audit";
import { clearAdminLoginLockout } from "@/lib/admin-lockout";
import { apiConsole } from "@/lib/logger";
import { resolveAdminPermissions } from "@/lib/admin-permissions";
import { requireSecurityOperationTotp } from "@/lib/admin-totp";
import { revokeSubsiteAdminSessionsSafe } from "@/lib/subsites-admin-session";
import { checkAccountLockout, recordLoginAttempt, clearLoginAttempts } from "@/lib/auth-security";
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from "@/types/auth";
import { parseAdminJsonBody } from "@/lib/request-body";
import { ADMIN_STEP_UP_COOKIE_NAME, ADMIN_STEP_UP_COOKIE_OPTIONS } from "@/lib/admin-step-up";
import {
  ADMIN_TOTP_SETUP_COOKIE_NAME,
  ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
} from "@/lib/admin-totp-recovery";
import { z } from "zod";

// GET /api/admin/me - 获取当前登录的管理员信息
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export const GET = withAuth(async (request: NextRequest, admin) => {
  try {
    return NextResponse.json({
      success: true,
      data: {
        user: {
          id: admin.id,
          email: admin.email,
          name: admin.name,
          role: admin.role,
          // 有效权限（含个人覆盖），前端据此渲染导航与操作按钮
          permissions: resolveAdminPermissions(admin.role, admin.permissionOverrides),
          // 是否存在个人权限覆盖；用于侧边栏显示“自定义管理”
          customized: admin.role !== "owner" && (admin.permissionOverrides?.length ?? 0) > 0,
        },
      },
    });
  } catch (error) {
    apiConsole.error("获取用户信息失败:", error);
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "获取用户信息失败",
        },
      },
      { status: 500 }
    );
  }
});

const updateMeSchema = z
  .object({
    name: z.string().min(1).max(50).optional(),
    currentPassword: z.string().optional(),
    newPassword: passwordSchema.optional(),
    // 已启用 TOTP 时改密必须携带二次验证码（或备用码），防会话/密码泄露后单因素改密
    totpCode: z.string().max(20).optional(),
  })
  .refine((data) => !data.newPassword || data.currentPassword, {
    message: "修改密码需要提供当前密码",
    path: ["currentPassword"],
  });

// PUT /api/admin/me - 更新当前管理员个人资料
export const PUT = withAuth(async (request: NextRequest, admin) => {
  try {
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const data = updateMeSchema.parse(bodyResult.data);

    const updateData: Record<string, unknown> = {};

    if (data.name) {
      updateData.name = data.name;
    }

    if (data.newPassword && data.currentPassword) {
      const adminRecord = await prisma.admin.findUnique({
        where: { id: admin.id },
        select: { password: true, totpEnabled: true },
      });
      if (!adminRecord) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "账号不存在" } },
          { status: 404 }
        );
      }
      // 账户级防爆破：持有会话者也限制旧密码试错次数。
      // 使用独立 scope（admin_password:），与管理员登录锁定桶隔离，
      // 防止改密试错连带锁死登录（与用户侧 password: scope 同口径，见 lib/password-manage.ts）
      const scopeId = `admin_password:${admin.email}`;
      const { locked, remainingMinutes } = await checkAccountLockout(scopeId);
      if (locked) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "ACCOUNT_LOCKED",
              message: `操作过于频繁，请在 ${remainingMinutes} 分钟后重试`,
            },
          },
          { status: 429 }
        );
      }
      const bcrypt = await import("bcryptjs");
      const valid = await bcrypt.compare(data.currentPassword, adminRecord.password);
      if (!valid) {
        await recordLoginAttempt(scopeId, false, request, "password_incorrect", "admin");
        return NextResponse.json(
          { success: false, error: { code: "INVALID_PASSWORD", message: "当前密码错误" } },
          { status: 400 }
        );
      }
      // 旧密码校验通过：清除该 scope 的失败记录
      await clearLoginAttempts(scopeId);

      // 已启用二次验证：改密必须通过 TOTP/备用码（与关闭 2FA、资金操作同口径）
      if (adminRecord.totpEnabled) {
        const totpResponse = await requireSecurityOperationTotp(admin.id, data.totpCode, {
          request,
          admin,
        });
        if (totpResponse) return totpResponse;
      }

      updateData.password = await hashPassword(data.newPassword);
      updateData.mustChangePassword = false;
      // 改密后递增会话版本：旧 token 立即永久失效（新登录不受影响）
      updateData.tokenVersion = { increment: 1 };
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { success: false, error: { code: "NO_CHANGES", message: "没有需要更新的字段" } },
        { status: 400 }
      );
    }

    const auditDetail = {
      updatedFields: Object.keys(updateData).filter((k) => k !== "password"),
      passwordChanged: Boolean(updateData.password),
    };
    const auditId = await beginAuditLog({
      action: "update_admin",
      targetType: "admin",
      targetId: admin.id,
      detail: auditDetail,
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

    let clearedLoginAttempts = 0;
    const updatedAdmin = await prisma
      .$transaction(async (tx) => {
        if (updateData.password) {
          clearedLoginAttempts = await clearAdminLoginLockout(admin.email, tx);
        }
        const updated = await tx.admin.update({
          where: { id: admin.id },
          data: updateData,
          select: { id: true, email: true, name: true, role: true },
        });
        await finishAuditLogTx(
          tx,
          auditId,
          "SUCCESS",
          { ...auditDetail, clearedLoginAttempts },
          updated.id
        );
        return updated;
      })
      .catch(async (error) => {
        await finishAuditLog(auditId, "FAILURE", auditDetail);
        throw error;
      });

    const subsiteRevocations = updateData.password
      ? await revokeSubsiteAdminSessionsSafe(
          {
            id: updatedAdmin.id,
            email: updatedAdmin.email,
            name: updatedAdmin.name,
            role: updatedAdmin.role,
            permissionOverrides: admin.permissionOverrides ?? [],
          },
          "AdminMe:passwordChange",
          {
            actor: {
              id: admin.id,
              email: admin.email,
              name: admin.name,
              role: admin.role,
              permissionOverrides: admin.permissionOverrides ?? [],
            },
            reason: "admin_password_change",
          }
        )
      : [];

    if (subsiteRevocations.length > 0) {
      await finishAuditLog(auditId, "SUCCESS", { subsiteRevocations });
    }

    // 修改密码后 tokenVersion 已递增，全部旧会话（含当前会话）失效。
    // 清除当前 Cookie，要求重新登录；不要写用户级黑名单，否则新登录也会被误拦。
    if (updateData.password) {
      const response = NextResponse.json({ success: true, data: updatedAdmin });
      response.cookies.set(AUTH_COOKIE_NAME, "", { ...COOKIE_OPTIONS, maxAge: 0 });
      response.cookies.set(ADMIN_STEP_UP_COOKIE_NAME, "", {
        ...ADMIN_STEP_UP_COOKIE_OPTIONS,
        maxAge: 0,
      });
      response.cookies.set(ADMIN_TOTP_SETUP_COOKIE_NAME, "", {
        ...ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
        maxAge: 0,
      });
      return response;
    }

    return NextResponse.json({ success: true, data: updatedAdmin });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }
    apiConsole.error("更新管理员信息失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新失败" } },
      { status: 500 }
    );
  }
});
