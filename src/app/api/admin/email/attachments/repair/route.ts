import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { repairMissingEmailAttachments } from "@/lib/email/repair";
import { scanPendingEmailAttachments } from "@/lib/email/scan";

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
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮箱账号管理" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:accounts", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    await createAuditLogStrict({
      action: "email_attachment_repair",
      targetType: "system",
      targetId: "email-attachments",
      targetLabel: "邮件附件修复",
      detail: { mode: "manual" },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });

    void (async () => {
      try {
        const repair = await repairMissingEmailAttachments();
        const scan = await scanPendingEmailAttachments();
        apiConsole.info(
          `[AdminEmail] 手动附件维护完成：检查 ${repair.checked}，缺失 ${repair.missing}，修复 ${repair.repaired}；补扫 ${scan.checked}`
        );
      } catch (error) {
        apiConsole.error("[AdminEmail] 手动附件维护失败:", error);
      }
    })();

    return NextResponse.json(
      {
        success: true,
        data: { started: true, message: "附件修复与补扫已开始，请稍后查看日志" },
      },
      { status: 202, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 手动附件维护请求失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
