import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireFreshAdminTotp } from "@/lib/admin-totp";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import {
  decryptEmailAdminPassword,
  getEmailAdminCredential,
  sanitizeEmailConsoleUrl,
} from "@/lib/email/accounts";
import { isEmailCredentialKeyConfigured } from "@/lib/email/credentials";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const RevealSchema = z.object({
  totpCode: z.string().trim().min(6).max(20),
});

function jsonError(code: string, message: string, status = 400) {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: NO_STORE_HEADERS }
  );
}

export async function POST(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (admin.role !== "owner")
      return jsonError("OWNER_REQUIRED", "仅主管理员可查看管理员凭据", 403);
    if (!hasAdminPermission(admin, "email:credentials:read")) {
      return jsonError("FORBIDDEN", "权限不足：邮箱管理员凭据查看", 403);
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:credential", admin.id);
    if (limited) return limited;
    if (!isEmailCredentialKeyConfigured()) {
      return jsonError("EMAIL_NOT_CONFIGURED", "邮件服务未配置加密密钥", 503);
    }

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = RevealSchema.safeParse(bodyResult.data);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "请输入有效的验证码");

    const totpFailure = await requireFreshAdminTotp(admin.id, parsed.data.totpCode);
    if (totpFailure) return totpFailure;

    const credential = await getEmailAdminCredential();
    if (!credential) return jsonError("NOT_CONFIGURED", "尚未设置邮箱管理员凭据", 404);

    const password = decryptEmailAdminPassword(credential);

    await createAuditLogStrict({
      action: "email_admin_credential_view",
      targetType: "email_admin_credential",
      targetId: credential.id,
      targetLabel: credential.account,
      detail: { account: credential.account },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "totp",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          account: credential.account,
          password,
          consoleUrl: sanitizeEmailConsoleUrl(credential.consoleUrl),
          updatedAt: credential.updatedAt.toISOString(),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 查看邮箱管理员凭据失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}
