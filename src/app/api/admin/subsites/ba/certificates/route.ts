import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { parseAdminJsonBody } from "@/lib/request-body";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { createBaStepUpTicket } from "@/lib/ba-certificate-action-route";
import { mapBaError } from "@/lib/ba-complaints";
import { baCertificateRequest } from "@/lib/ba-certificate-proxy";
import {
  notifyBaCertificateIssued,
  notifyBaCertificatePendingReview,
} from "@/lib/ba-certificate-notify";
import type { BaCertificateListData, BaCertificateListItem } from "@/lib/ba-certificates";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

export async function GET(request: NextRequest) {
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

  const search = request.nextUrl.searchParams;
  const result = await baCertificateRequest<BaCertificateListData>(
    admin,
    "/api/internal/admin/certificates",
    {
      query: {
        page: search.get("page") || 1,
        pageSize: search.get("pageSize") || 20,
        status: search.get("status") || "ALL",
        q: search.get("q") || undefined,
      },
    }
  );
  if (!result.ok) return mapBaError(result);
  const listData = result.data;
  const safeListData = {
    ...listData,
    items: listData.items.map((item) => ({ ...item, phone: null })),
  };
  return NextResponse.json({ success: true, data: safeListData }, { headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401, headers: NO_STORE }
    );
  }
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const rate = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rate) return rate;

  const parsed = await parseAdminJsonBody<{
    mode?: "submit" | "issue";
    draft?: unknown;
    idempotencyKey?: string;
  }>(request);
  if (!parsed.ok) return parsed.response;
  const mode = parsed.data.mode === "issue" ? "issue" : "submit";
  const required = mode === "issue" ? "ba:certificates:issue" : "ba:certificates:submit";
  if (!hasAdminPermission(admin, required)) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限执行该证书操作" } },
      { status: 403, headers: NO_STORE }
    );
  }
  let stepUpTicket: string | undefined;
  if (mode === "issue") {
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;
    const ticketResult = await createBaStepUpTicket(
      { id: admin.id, ver: admin.ver },
      "ba.certificates.issue",
      "new"
    );
    if (!ticketResult.ok) return ticketResult.response;
    stepUpTicket = ticketResult.ticket;
  }
  if (!parsed.data.draft || typeof parsed.data.draft !== "object") {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_DRAFT", message: "证书数据无效" } },
      { status: 400, headers: NO_STORE }
    );
  }

  const idempotencyKey =
    parsed.data.idempotencyKey || request.headers.get("x-idempotency-key") || crypto.randomUUID();
  const sealSource =
    mode === "issue"
      ? (parsed.data.draft as { sealImage?: unknown }).sealImage
        ? "custom"
        : "default"
      : undefined;
  const auditDetail = {
    mode,
    idempotencyKey,
    ...(sealSource ? { sealSource } : {}),
  };
  const auditId = await beginAuditLog({
    action: mode === "issue" ? "ba_certificate_issue" : "ba_certificate_submit",
    targetType: "ba_certificate",
    targetId: undefined,
    targetLabel: mode === "issue" ? "new-certificate" : "certificate-submission",
    detail: auditDetail,
    ...adminAuditContext(admin, request, { authMethod: mode === "issue" ? "step_up" : "session" }),
  });
  if (!auditId) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝执行" },
      },
      { status: 503, headers: NO_STORE }
    );
  }
  const result = await baCertificateRequest<unknown>(admin, "/api/internal/admin/certificates", {
    method: "POST",
    idempotencyKey,
    body: { mode, draft: parsed.data.draft, idempotencyKey },
    stepUpTicket,
  });
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { ...auditDetail, errorCode: result.code });
    return mapBaError(result);
  }

  const resultTargetId =
    result.data && typeof result.data === "object" && "id" in result.data
      ? String((result.data as { id: unknown }).id)
      : undefined;
  await finishAuditLog(
    auditId,
    "SUCCESS",
    {
      ...auditDetail,
      ...(result.data && typeof result.data === "object" && "certNumber" in result.data
        ? { certNumber: String((result.data as { certNumber: unknown }).certNumber) }
        : {}),
    },
    resultTargetId
  );

  if (mode === "issue" && result.data && typeof result.data === "object") {
    notifyBaCertificateIssued(result.data as Partial<BaCertificateListItem>, idempotencyKey);
  }
  if (mode === "submit" && result.data && typeof result.data === "object") {
    const certificate = result.data as Partial<BaCertificateListItem>;
    if (!certificate.displayStatus || certificate.displayStatus === "PENDING") {
      notifyBaCertificatePendingReview(certificate, idempotencyKey, admin.name);
    }
  }

  const safeData =
    result.data && typeof result.data === "object"
      ? { ...(result.data as Record<string, unknown>), phone: null }
      : result.data;
  return NextResponse.json({ success: true, data: safeData }, { headers: NO_STORE });
}
