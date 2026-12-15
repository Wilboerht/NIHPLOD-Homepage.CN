import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLogTx } from "@/lib/audit";
import { parseAdminJsonBody } from "@/lib/request-body";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { getEmailSettings, updateEmailSettings } from "@/lib/email/accounts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const SettingsSchema = z.object({
  signatureEnabled: z.boolean(),
  brandName: z.string().trim().max(120),
  tagline: z.string().trim().max(200),
  website: z
    .string()
    .trim()
    .max(500)
    .refine((value) => {
      if (!value) return true;
      try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    }, "网站需为 http(s) URL"),
  contactEmail: z.string().trim().max(200),
  contactPhone: z.string().trim().max(100),
  contactWechat: z.string().trim().max(100),
  address: z.string().trim().max(500),
  footerText: z.string().trim().max(1000),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "强调色需为 #RRGGBB 格式"),
});

type EmailSettingsRecord = Awaited<ReturnType<typeof getEmailSettings>>;

function serializeSettings(settings: EmailSettingsRecord) {
  return {
    // 旧版纯文本签名：仅为兼容旧客户端保留，实际发信不再使用
    signatureText: settings.signatureText,
    signatureEnabled: settings.signatureEnabled,
    brandName: settings.brandName,
    tagline: settings.tagline,
    website: settings.website,
    contactEmail: settings.contactEmail,
    contactPhone: settings.contactPhone,
    contactWechat: settings.contactWechat,
    address: settings.address,
    footerText: settings.footerText,
    accentColor: settings.accentColor,
    updatedAt: settings.updatedAt ? new Date(settings.updatedAt).toISOString() : null,
  };
}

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
      { success: true, data: serializeSettings(settings) },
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
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const parsed = SettingsSchema.safeParse(body.data);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message || "参数格式错误";
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const settings = await prisma.$transaction(async (tx) => {
      const updated = await updateEmailSettings(parsed.data, admin.id, tx);
      await createAuditLogTx(tx, {
        action: "email_settings_update",
        targetType: "system",
        targetId: "email-settings",
        detail: {
          signatureEnabled: updated.signatureEnabled,
          brandName: updated.brandName,
          accentColor: updated.accentColor,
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
      return updated;
    });

    return NextResponse.json(
      { success: true, data: serializeSettings(settings) },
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
