import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { getEmailSettings, updateEmailSettings } from "@/lib/email/accounts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const SettingsSchema = z.object({
  signatureText: z.string().max(4000).optional().nullable(),
});

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件服务查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const limited = await checkAdminRateLimit(request, "email:read", admin.id);
    if (limited) return limited;

    const settings = await getEmailSettings();
    return NextResponse.json(
      {
        success: true,
        data: {
          signatureText: settings.signatureText,
          updatedAt: settings.updatedAt ? new Date(settings.updatedAt).toISOString() : null,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 读取邮件设置失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PUT(request: NextRequest) {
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件设置管理" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:settings", admin.id);
    if (limited) return limited;

    const parsed = SettingsSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const settings = await updateEmailSettings(parsed.data.signatureText ?? null, admin.id);

    await createAuditLogStrict({
      action: "email_settings_update",
      targetType: "system",
      targetId: "email-settings",
      detail: { signatureLength: (settings.signatureText ?? "").length },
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
          signatureText: settings.signatureText,
          updatedAt: settings.updatedAt ? new Date(settings.updatedAt).toISOString() : null,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 更新邮件设置失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
