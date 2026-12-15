import { NextRequest, NextResponse } from "next/server";
import { readJsonBodyCappedOrDefault } from "@/lib/request-body";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLog } from "@/lib/audit";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { canAccessEmailAccount } from "@/lib/email/access";
import {
  isEmailAccountSyncActive,
  syncAllEmailAccounts,
  syncEmailAccountById,
} from "@/lib/email/imap-sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function POST(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件同步" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:sync", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const body = await readJsonBodyCappedOrDefault<Record<string, unknown>>(request, {});
    const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (accountId && !validateCUID(accountId)) return invalidIdResponse();
    if (accountId) {
      const account = await prisma.emailAccount.findUnique({
        where: { id: accountId },
        select: { isEnabled: true, allowedRoles: true },
      });
      if (!account) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "邮箱账号不存在" } },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      if (!account.isEnabled) {
        return NextResponse.json(
          { success: false, error: { code: "EMAIL_ACCOUNT_DISABLED", message: "该邮箱已停用" } },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
      if (!canAccessEmailAccount(admin.role, account.allowedRoles)) {
        return NextResponse.json(
          { success: false, error: { code: "FORBIDDEN", message: "无权同步该邮箱" } },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      const lease = await prisma.cronTaskLock.findUnique({
        where: { taskName: `email-sync:${accountId}` },
        select: { lockedUntil: true },
      });
      if (lease && lease.lockedUntil > new Date()) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "EMAIL_SYNC_RUNNING", message: "该邮箱正在同步中，请稍后" },
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
    }
    if (accountId && isEmailAccountSyncActive(accountId)) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "EMAIL_SYNC_RUNNING", message: "该邮箱正在同步中，请稍后" },
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const runStartedAt = new Date();
    const runRecord = await prisma.cronTaskRun
      .create({
        data: {
          taskKey: "sync-email-inboxes",
          taskName: "Sync Email Inboxes",
          trigger: "manual",
          status: "RUNNING",
          success: null,
          adminId: admin.id,
          adminEmail: admin.email,
          adminName: admin.name,
          startedAt: runStartedAt,
          heartbeatAt: runStartedAt,
          timeoutMs: 10 * 60 * 1000,
        },
        select: { id: true },
      })
      .catch(() => null);

    const finishRun = async (status: "SUCCESS" | "FAILED", error?: string) => {
      if (!runRecord) return;
      const finishedAt = new Date();
      await prisma.cronTaskRun
        .update({
          where: { id: runRecord.id },
          data: {
            status,
            success: status === "SUCCESS",
            error: error ? error.slice(0, 2000) : null,
            finishedAt,
            heartbeatAt: finishedAt,
          },
        })
        .catch(() => undefined);
    };

    const task = accountId ? syncEmailAccountById(accountId) : syncAllEmailAccounts(admin.role);
    void task
      .then(async (result) => {
        const results = Array.isArray(result) ? result : [result];
        const created = results.reduce((sum, item) => sum + item.created, 0);
        const failures = results.filter((item) => item.error && !item.error.includes("正在同步中"));
        apiConsole.info(
          `[AdminEmail] 手动同步完成：处理 ${results.length} 个账号，新邮件 ${created} 封${
            failures.length > 0 ? `，失败 ${failures.length} 个` : ""
          }`
        );
        for (const failure of failures) {
          apiConsole.warn(
            `[AdminEmail] 手动同步失败: ${failure.address || failure.accountId} ${failure.error}`
          );
        }
        await finishRun(
          failures.length === 0 ? "SUCCESS" : "FAILED",
          failures
            .map((failure) => `${failure.address || failure.accountId}: ${failure.error}`)
            .join("; ")
        );
      })
      .catch(async (error) => {
        apiConsole.error("[AdminEmail] 手动同步后台任务异常:", error);
        await finishRun("FAILED", error instanceof Error ? error.message : String(error));
      });

    await createAuditLog({
      action: "email_sync_manual",
      targetType: "system",
      targetId: accountId || "all",
      detail: {
        accountId: accountId || null,
        mode: "async",
      },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          started: true,
          accountId: accountId || null,
          message: "同步已开始，稍后自动刷新",
        },
      },
      { status: 202, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 手动同步失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
