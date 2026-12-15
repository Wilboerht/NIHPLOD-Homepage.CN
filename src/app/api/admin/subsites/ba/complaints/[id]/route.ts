import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { canReadBaComplaints, hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { baActorRequest } from "@/lib/ba-certificate-proxy";
import {
  mapBaError,
  type BaComplaintActionData,
  type BaComplaintDetailData,
} from "@/lib/ba-complaints";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const statusSchema = z
  .object({
    status: z.enum(["INVESTIGATING", "RESOLVED", "REJECTED"]).optional(),
    review_note: z.string().max(2000).optional(),
  })
  .refine((data) => data.status !== undefined || data.review_note !== undefined, {
    message: "至少提供 status 或 review_note",
  });

function jsonError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!canReadBaComplaints(admin)) {
    return jsonError("FORBIDDEN", "无权限查看 BA 举报", 403);
  }

  const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  const { id } = await params;
  // 默认永不返回敏感联系方式/证据；必须走 /reveal + TOTP + 严格审计。
  const result = await baActorRequest<BaComplaintDetailData>(
    admin,
    `/api/internal/admin/complaints/${encodeURIComponent(id)}`,
    { query: { includeSensitive: "false" } }
  );
  if (!result.ok) return mapBaError(result);

  return NextResponse.json(
    {
      success: true,
      data: { ...result.data, sensitive: false },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!hasAdminPermission(admin, "ba:complaints:write")) {
    return jsonError("FORBIDDEN", "无权限处理 BA 举报", 403);
  }

  const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  const parsedBody = await parseAdminJsonBody<unknown>(request);
  if (!parsedBody.ok) return parsedBody.response;
  const parsed = statusSchema.safeParse(parsedBody.data);
  if (!parsed.success) {
    return jsonError("INVALID_PARAMS", "状态或审核备注无效", 400);
  }

  const { id } = await params;
  const auditDetail = {
    status: parsed.data.status ?? null,
    hasReviewNote: Boolean(parsed.data.review_note),
  };
  const auditId = await beginAuditLog({
    action: "ba_complaint_status_update",
    targetType: "ba_complaint",
    targetId: id,
    targetLabel: id,
    detail: auditDetail,
    ...adminAuditContext(admin, request),
  });
  if (!auditId) {
    return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，已拒绝处置举报", 503);
  }
  const result = await baActorRequest<BaComplaintActionData>(
    admin,
    `/api/internal/admin/complaints/${encodeURIComponent(id)}/status`,
    {
      method: "POST",
      body: {
        status: parsed.data.status,
        review_note: parsed.data.review_note,
      },
    }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { ...auditDetail, errorCode: result.code });
    return mapBaError(result);
  }
  await finishAuditLog(auditId, "SUCCESS", auditDetail);

  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!hasAdminPermission(admin, "ba:complaints:delete")) {
    return jsonError("FORBIDDEN", "无权限删除 BA 举报", 403);
  }

  const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  const stepUpResponse = await requireAdminStepUp(request, admin);
  if (stepUpResponse) return stepUpResponse;

  const { id } = await params;
  const auditId = await beginAuditLog({
    action: "ba_complaint_delete",
    targetType: "ba_complaint",
    targetId: id,
    targetLabel: id,
    detail: { softDeleted: true },
    reason: "soft_delete",
    ...adminAuditContext(admin, request, { authMethod: "step_up" }),
  });
  if (!auditId) {
    return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，已拒绝删除举报", 503);
  }
  const result = await baActorRequest<{ id: string }>(
    admin,
    `/api/internal/admin/complaints/${encodeURIComponent(id)}/delete`,
    { method: "POST", body: {} }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { softDeleted: false, errorCode: result.code });
    return mapBaError(result);
  }
  await finishAuditLog(auditId, "SUCCESS", { softDeleted: true });

  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}
