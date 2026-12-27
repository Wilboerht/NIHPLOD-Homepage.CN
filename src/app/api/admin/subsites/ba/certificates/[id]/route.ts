import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";
import { beginAuditLog, createAuditLogStrict, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { apiConsole } from "@/lib/logger";
import { mapBaError } from "@/lib/ba-complaints";
import { baCertificateRequest } from "@/lib/ba-certificate-proxy";
import { notifyBaCertificatePendingReview } from "@/lib/ba-certificate-notify";
import type { BaCertificateDetail } from "@/lib/ba-certificates";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401, headers: NO_STORE }
    );
  }
  if (!hasAdminPermission(admin, "ba:certificates:read")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限查看 BA 证书" } },
      { status: 403, headers: NO_STORE }
    );
  }
  const rate = await checkAdminRateLimit(request, "admin-read", admin.id);
  if (rate) return rate;
  const { id } = await params;
  const result = await baCertificateRequest<BaCertificateDetail>(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}`
  );
  if (!result.ok) return mapBaError(result);
  const canViewSensitive = hasAdminPermission(admin, "ba:certificates:sensitive:read");
  const revealSensitiveRequested = request.nextUrl.searchParams.get("reveal") === "1";
  if (revealSensitiveRequested && !canViewSensitive) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限查看证书完整手机号" } },
      { status: 403, headers: NO_STORE }
    );
  }
  let revealSensitive = false;
  if (revealSensitiveRequested) {
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;
    revealSensitive = true;
  }
  if (revealSensitive) {
    try {
      await createAuditLogStrict({
        action: "ba_certificate_view",
        targetType: "ba_certificate",
        targetId: id,
        targetLabel: result.data.certificate.certNumber,
        detail: {
          sensitive: true,
          reveal: true,
          phone: result.data.certificate.phoneMasked ?? null,
        },
        ...adminAuditContext(admin, request, { authMethod: "step_up" }),
      });
    } catch (error) {
      apiConsole.error("[BaCertificateView] 审计写入失败", error);
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看" },
        },
        { status: 503, headers: NO_STORE }
      );
    }
  }
  // 默认剥离完整手机号；仅显式 reveal=1 且通过 step-up 后返回完整值
  const data = revealSensitive
    ? result.data
    : {
        ...result.data,
        certificate: { ...result.data.certificate, phone: null },
      };
  return NextResponse.json({ success: true, data }, { headers: NO_STORE });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401, headers: NO_STORE }
    );
  }
  if (!hasAdminPermission(admin, "ba:certificates:update")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限修改 BA 证书" } },
      { status: 403, headers: NO_STORE }
    );
  }
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const rate = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rate) return rate;
  const parsed = await parseAdminJsonBody<{ draft?: unknown; idempotencyKey?: string }>(request);
  if (!parsed.ok) return parsed.response;
  if (!parsed.data.draft || typeof parsed.data.draft !== "object") {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_DRAFT", message: "证书数据无效" } },
      { status: 400, headers: NO_STORE }
    );
  }
  const { id } = await params;
  const idempotencyKey =
    parsed.data.idempotencyKey || request.headers.get("x-idempotency-key") || crypto.randomUUID();
  const auditId = await beginAuditLog({
    action: "ba_certificate_update",
    targetType: "ba_certificate",
    targetId: id,
    targetLabel: id,
    detail: { idempotencyKey },
    ...adminAuditContext(admin, request),
  });
  if (!auditId) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝修改" },
      },
      { status: 503, headers: NO_STORE }
    );
  }
  // 编辑表单不回显完整手机号；留空表示保持原手机号，不能把空串提交给 BA 造成清空
  const rawDraft = parsed.data.draft as Record<string, unknown>;
  const requestDraft =
    typeof rawDraft.phone === "string" && rawDraft.phone.trim() === ""
      ? Object.fromEntries(Object.entries(rawDraft).filter(([key]) => key !== "phone"))
      : rawDraft;
  const result = await baCertificateRequest<BaCertificateDetail["certificate"]>(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      idempotencyKey,
      body: { draft: requestDraft, idempotencyKey },
    }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { idempotencyKey, errorCode: result.code });
    return mapBaError(result);
  }
  await finishAuditLog(
    auditId,
    "SUCCESS",
    { idempotencyKey, certNumber: result.data?.certNumber ?? null },
    id
  );
  if (!result.data?.displayStatus || result.data.displayStatus === "PENDING") {
    notifyBaCertificatePendingReview(result.data, idempotencyKey, admin.name);
  }
  // 完整手机号必须走详情 reveal=1 + step-up + 审计；PATCH 响应始终剥离
  const responseData = result.data ? { ...result.data, phone: null } : result.data;
  return NextResponse.json({ success: true, data: responseData }, { headers: NO_STORE });
}
