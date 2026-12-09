import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { createAuditLog } from "@/lib/audit";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { apiConsole } from "@/lib/logger";
import { syncAllEmailAccounts, syncEmailAccountById } from "@/lib/email/imap-sync";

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

    const body = await request.json().catch(() => ({}));
    const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (accountId && !validateCUID(accountId)) return invalidIdResponse();

    const results = accountId
      ? [await syncEmailAccountById(accountId)]
      : await syncAllEmailAccounts();

    await createAuditLog({
      action: "email_sync_manual",
      targetType: "system",
      targetId: accountId || "all",
      detail: {
        accountId: accountId || null,
        fetched: results.reduce((sum, result) => sum + result.fetched, 0),
        created: results.reduce((sum, result) => sum + result.created, 0),
        failures: results.filter((result) => result.error).length,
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
          results: results.map((result) => ({
            accountId: result.accountId,
            address: result.address,
            fetched: result.fetched,
            created: result.created,
            skipped: result.skipped,
            error: result.error ?? null,
          })),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 手动同步失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
