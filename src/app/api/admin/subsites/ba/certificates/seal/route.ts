import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { readFormDataBody } from "@/lib/request-body";
import { mapBaError } from "@/lib/ba-complaints";
import { baCertificateRequest } from "@/lib/ba-certificate-proxy";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";

export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401 }
    );
  }
  if (!hasAdminPermission(admin, "ba:certificates:issue")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限上传证书签章" } },
      { status: 403 }
    );
  }
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const rate = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rate) return rate;
  const stepUp = await requireAdminStepUp(request, admin);
  if (stepUp) return stepUp;

  let formData: FormData;
  try {
    formData = await readFormDataBody(request, MAX_BYTES + 1024 * 1024);
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_BODY", message: "签章上传请求无效" } },
      { status: 400 }
    );
  }
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { success: false, error: { code: "FILE_REQUIRED", message: "请选择签章图片" } },
      { status: 400 }
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { success: false, error: { code: "FILE_TOO_LARGE", message: "签章图片不能超过 5MB" } },
      { status: 413 }
    );
  }
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_TYPE", message: "签章仅支持 PNG/JPEG/WebP" } },
      { status: 400 }
    );
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  const auditId = await beginAuditLog({
    action: "ba_certificate_seal_upload",
    targetType: "ba_certificate",
    targetLabel: "signature-seal",
    detail: { size: file.size, type: file.type },
    ...adminAuditContext(admin, request, { authMethod: "step_up" }),
  });
  if (!auditId) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝上传签章" },
      },
      { status: 503 }
    );
  }
  const result = await baCertificateRequest<{ url: string }>(
    admin,
    "/api/internal/admin/certificates/seal",
    {
      method: "POST",
      body: {
        contentType: file.type,
        dataBase64: buffer.toString("base64"),
      },
    }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { errorCode: result.code });
    return mapBaError(result);
  }
  await finishAuditLog(auditId, "SUCCESS", { size: file.size, type: file.type });
  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}
