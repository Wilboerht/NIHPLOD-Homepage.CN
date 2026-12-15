/**
 * 管理员 TOTP 状态查询
 * GET /api/admin/totp/status
 */
import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { isAdminTotpRebindActive } from "@/lib/admin-totp-rebind";
import { isAdminTotpReady } from "@/lib/admin-totp-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

export const GET = withAuth(async (request: NextRequest, adminPayload) => {
  try {
    const admin = await prisma.admin.findUnique({
      where: { id: adminPayload.id },
      select: {
        totpEnabled: true,
        totpSecret: true,
        totpResetRequired: true,
        totpEnabledAt: true,
        totpBackupCodes: true,
        tokenVersion: true,
        totpRebind: { select: { id: true, expiresAt: true, tokenVersion: true } },
      },
    });
    const totpReady = admin ? isAdminTotpReady(admin) : false;

    // 备用码使用后会从数组中移除，剩余数量即可用数量
    let backupCodesRemaining = 0;
    if (admin?.totpBackupCodes) {
      try {
        const codes: unknown = JSON.parse(admin.totpBackupCodes);
        backupCodesRemaining = Array.isArray(codes) ? codes.length : 0;
      } catch {
        backupCodesRemaining = 0;
      }
    }

    // 历史管理员可能已启用 TOTP 但 totpEnabledAt 为空：回退到最近一次成功启用审计记录，
    // 只做读取回填，不在 GET 请求里写库。
    let totpEnabledAt = totpReady ? (admin?.totpEnabledAt?.toISOString() ?? null) : null;
    if (totpReady && !totpEnabledAt) {
      const enabledAudit = await prisma.auditLog.findFirst({
        where: {
          action: "update_admin",
          targetType: "admin",
          targetId: adminPayload.id,
          outcome: "SUCCESS",
          detail: { path: ["action"], equals: "totp_enabled" },
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      totpEnabledAt = enabledAudit?.createdAt.toISOString() ?? null;
    }

    const rebindActive =
      totpReady &&
      admin?.totpRebind?.tokenVersion === admin?.tokenVersion &&
      isAdminTotpRebindActive(admin?.totpRebind);

    const response = NextResponse.json({
      success: true,
      data: {
        totpEnabled: totpReady,
        totpEnabledAt,
        backupCodesRemaining,
        rebindPending: rebindActive,
        rebindId: rebindActive ? (admin?.totpRebind?.id ?? null) : null,
        rebindExpiresAt: rebindActive ? (admin?.totpRebind?.expiresAt.toISOString() ?? null) : null,
      },
    });
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch (error) {
    apiConsole.error("[TOTP Status] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
