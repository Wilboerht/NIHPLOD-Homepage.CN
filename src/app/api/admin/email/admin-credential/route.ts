import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireFreshAdminTotp } from "@/lib/admin-totp";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { parseAdminJsonBody } from "@/lib/request-body";
import { apiConsole } from "@/lib/logger";
import {
  EMAIL_PROVIDER,
  getEmailAdminCredential,
  sanitizeEmailConsoleUrl,
  upsertEmailAdminCredential,
} from "@/lib/email/accounts";
import { isEmailCredentialKeyConfigured } from "@/lib/email/credentials";
import { isValidEmailAddress } from "@/lib/email/address";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const UpdateSchema = z.object({
  account: z
    .string()
    .trim()
    .min(3)
    .max(254)
    .refine((value) => isValidEmailAddress(value), "邮箱地址格式不正确"),
  password: z.string().min(1).max(512).optional().nullable(),
  consoleUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine((value) => /^https?:\/\//i.test(value), "仅支持 http/https 地址")
    .optional()
    .nullable(),
  totpCode: z.string().trim().min(6).max(20),
});

function jsonError(code: string, message: string, status = 400) {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: NO_STORE_HEADERS }
  );
}

function ownerGuard(admin: { role: string } | null) {
  if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
  if (admin.role !== "owner")
    return jsonError("OWNER_REQUIRED", "仅主管理员可访问邮箱管理员凭据", 403);
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    const ownerError = ownerGuard(admin);
    if (ownerError) return ownerError;
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "email:credentials:read")) {
      return jsonError("FORBIDDEN", "权限不足：邮箱管理员凭据查看", 403);
    }
    const limited = await checkAdminRateLimit(request, "email:credential", admin.id);
    if (limited) return limited;

    const credential = await getEmailAdminCredential();
    return NextResponse.json(
      {
        success: true,
        data: {
          provider: EMAIL_PROVIDER,
          account: credential?.account ?? "postmaster@nihplod.cn",
          consoleUrl: sanitizeEmailConsoleUrl(credential?.consoleUrl),
          configured: Boolean(credential),
          updatedAt: credential?.updatedAt ? credential.updatedAt.toISOString() : null,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 读取邮箱管理员凭据失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    const ownerError = ownerGuard(admin);
    if (ownerError) return ownerError;
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return jsonError("FORBIDDEN", "权限不足：邮箱管理员凭据管理", 403);
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:credential", admin.id);
    if (limited) return limited;
    if (!isEmailCredentialKeyConfigured()) {
      return jsonError("EMAIL_NOT_CONFIGURED", "邮件服务未配置加密密钥", 503);
    }

    const parsedBody = await parseAdminJsonBody<unknown>(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = UpdateSchema.safeParse(parsedBody.data);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数格式错误");

    const totpFailure = await requireFreshAdminTotp(admin.id, parsed.data.totpCode);
    if (totpFailure) return totpFailure;

    const auditId = await beginAuditLog({
      action: "email_admin_credential_update",
      targetType: "email_admin_credential",
      targetLabel: parsed.data.account,
      detail: {
        account: parsed.data.account,
        passwordChanged: Boolean(parsed.data.password),
      },
      ...adminAuditContext(admin, request, { authMethod: "totp" }),
    });
    if (!auditId) {
      return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，已拒绝更新凭据", 503);
    }

    let credential: Awaited<ReturnType<typeof upsertEmailAdminCredential>>;
    try {
      credential = await upsertEmailAdminCredential({
        account: parsed.data.account,
        password: parsed.data.password ?? null,
        consoleUrl: parsed.data.consoleUrl ?? null,
        adminId: admin.id,
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "UPSERT_FAILED" });
      throw error;
    }
    await finishAuditLog(
      auditId,
      "SUCCESS",
      {
        account: credential.account,
        passwordChanged: Boolean(parsed.data.password),
      },
      credential.id
    );

    return NextResponse.json(
      {
        success: true,
        data: {
          account: credential.account,
          consoleUrl: sanitizeEmailConsoleUrl(credential.consoleUrl),
          configured: true,
          updatedAt: credential.updatedAt.toISOString(),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof Error && error.message === "EMAIL_ADMIN_PASSWORD_REQUIRED") {
      return jsonError("PASSWORD_REQUIRED", "首次保存必须填写管理员密码");
    }
    apiConsole.error("[AdminEmail] 更新邮箱管理员凭据失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}
