import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import prisma from "@/lib/prisma";
import { decryptTOTPSecret, verifyTOTP } from "@/lib/totp";
import { consumeAccessTokenOnce } from "@/lib/token-blacklist";
import { rateLimit } from "@/lib/ratelimit";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { revokeAllAdminStepUpGrants } from "@/lib/admin-step-up";
import { revokeSubsiteAdminSessionsSafe } from "@/lib/subsites-admin-session";
import { signToken } from "@/lib/jwt";
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from "@/types/auth";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const verifySchema = z.object({
  rebindId: z.string().trim().min(1).max(128),
  code: z.string().trim().length(6, "请输入 6 位验证码"),
});

export const POST = withAuth(async (request: NextRequest, adminPayload) => {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-totp-rebind-verify");
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = verifySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0].message },
        },
        { status: 400 }
      );
    }

    const now = new Date();
    const [admin, pending] = await Promise.all([
      prisma.admin.findUnique({
        where: { id: adminPayload.id },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          status: true,
          deletedAt: true,
          totpEnabled: true,
          tokenVersion: true,
        },
      }),
      prisma.adminTotpRebind.findFirst({
        where: {
          id: parsed.data.rebindId,
          adminId: adminPayload.id,
        },
        select: {
          id: true,
          encryptedSecret: true,
          backupCodes: true,
          tokenVersion: true,
          expiresAt: true,
        },
      }),
    ]);

    if (!admin || admin.deletedAt || admin.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: { code: "ADMIN_INACTIVE", message: "管理员账号不可用" } },
        { status: 401 }
      );
    }
    if (!admin.totpEnabled) {
      return NextResponse.json(
        { success: false, error: { code: "TOTP_NOT_ENABLED", message: "二次验证未启用" } },
        { status: 400 }
      );
    }
    if (!pending) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOTP_REBIND_NOT_PENDING", message: "更换验证器流程不存在或已被替换" },
        },
        { status: 409 }
      );
    }
    if (pending.expiresAt <= now) {
      await prisma.adminTotpRebind.deleteMany({
        where: { id: pending.id, adminId: adminPayload.id },
      });
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOTP_REBIND_EXPIRED", message: "更换验证器已超时，请重新开始" },
        },
        { status: 410 }
      );
    }
    if (pending.tokenVersion !== admin.tokenVersion) {
      await prisma.adminTotpRebind.deleteMany({
        where: { id: pending.id, adminId: admin.id },
      });
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "TOTP_REBIND_STALE",
            message: "账号安全状态已变更，请重新开始更换验证器",
          },
        },
        { status: 409 }
      );
    }

    const totpLimit = await rateLimit(`admin-totp-rebind-verify:${admin.id}`, "admin-totp");
    if (!totpLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOTP_RATE_LIMITED", message: "验证尝试过于频繁，请稍后再试" },
        },
        { status: 429 }
      );
    }

    let valid = false;
    try {
      valid = verifyTOTP(parsed.data.code, decryptTOTPSecret(pending.encryptedSecret));
    } catch {
      valid = false;
    }
    if (!valid) {
      return NextResponse.json(
        { success: false, error: { code: "TOTP_INVALID", message: "验证码错误" } },
        { status: 400 }
      );
    }
    if (!(await consumeAccessTokenOnce(`totp:${admin.id}:${parsed.data.code}`))) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOTP_INVALID", message: "验证码已被使用，请等待刷新后重试" },
        },
        { status: 400 }
      );
    }

    const auditDetail = { action: "totp_rebind_verified" };
    const auditId = await beginAuditLog({
      action: "admin_totp_rebind_verified",
      targetType: "admin",
      targetId: admin.id,
      detail: auditDetail,
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "totp",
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

    let tokenVersion: number;
    try {
      tokenVersion = await prisma.$transaction(async (tx) => {
        // 与 disable / backup-codes 保持相同的加锁顺序：先 admin 再 pending，避免并发死锁
        const updated = await tx.admin.updateMany({
          where: {
            id: admin.id,
            status: "ACTIVE",
            deletedAt: null,
            totpEnabled: true,
            tokenVersion: admin.tokenVersion,
          },
          data: {
            totpSecret: pending.encryptedSecret,
            totpBackupCodes: pending.backupCodes,
            totpEnabled: true,
            totpEnabledAt: new Date(),
            totpResetRequired: false,
            tokenVersion: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new Error("ADMIN_STATE_CHANGED");
        }
        const deleted = await tx.adminTotpRebind.deleteMany({
          where: {
            id: pending.id,
            adminId: admin.id,
            expiresAt: { gt: new Date() },
          },
        });
        if (deleted.count !== 1) {
          throw new Error("TOTP_REBIND_NOT_PENDING");
        }
        const fresh = await tx.admin.findUnique({
          where: { id: admin.id },
          select: { tokenVersion: true },
        });
        if (!fresh) {
          throw new Error("ADMIN_STATE_CHANGED");
        }
        return fresh.tokenVersion;
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", auditDetail);
      if (error instanceof Error && error.message === "TOTP_REBIND_NOT_PENDING") {
        return NextResponse.json(
          {
            success: false,
            error: { code: "TOTP_REBIND_NOT_PENDING", message: "更换验证器流程已被替换或已过期" },
          },
          { status: 409 }
        );
      }
      if (error instanceof Error && error.message === "ADMIN_STATE_CHANGED") {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ADMIN_STATE_CHANGED", message: "账号安全状态已变更，请刷新后重试" },
          },
          { status: 409 }
        );
      }
      throw error;
    }

    await revokeAllAdminStepUpGrants(admin.id).catch((error) =>
      apiConsole.warn("[AdminTOTPRebind] step-up revoke failed", error)
    );
    await revokeSubsiteAdminSessionsSafe(
      { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
      "AdminTOTPRebind",
      { reason: "admin_totp_rebound" }
    );
    await finishAuditLog(auditId, "SUCCESS", auditDetail);

    const token = await signToken({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      ver: tokenVersion,
    });
    const response = NextResponse.json({ success: true, data: { message: "验证器已更换" } });
    response.cookies.set(AUTH_COOKIE_NAME, token, COOKIE_OPTIONS);
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch (error) {
    apiConsole.error("[AdminTOTPRebind] verify failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
