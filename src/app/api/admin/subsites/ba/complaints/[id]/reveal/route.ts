import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { baActorRequest } from "@/lib/ba-certificate-proxy";
import { mapBaError, type BaComplaintDetailData } from "@/lib/ba-complaints";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * 显式查看 BA 举报敏感联系方式与证据：
 * - 必须 ba:complaints:sensitive:read + TOTP；
 * - 审计写入失败时拒绝返回（fail-closed）。
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权管理员访问" } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (!hasAdminPermission(admin, "ba:complaints:sensitive:read")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限查看 BA 举报敏感信息" } },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  const limited = await checkAdminRateLimit(request, "ba-complaint-reveal", admin.id);
  if (limited) return limited;
  const stepUp = await requireAdminStepUp(request, admin);
  if (stepUp) return stepUp;

  const { id } = await params;
  const result = await baActorRequest<BaComplaintDetailData>(
    admin,
    `/api/internal/admin/complaints/${encodeURIComponent(id)}`,
    { query: { includeSensitive: "true" } }
  );
  if (!result.ok) return mapBaError(result);

  try {
    await createAuditLogStrict({
      action: "ba_complaint_view",
      targetType: "ba_complaint",
      targetId: id,
      detail: { sensitive: true },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "step_up",
      sessionJti: admin.jti,
      adminId: admin.id,
      request,
    });
  } catch (error) {
    apiConsole.error("[BAComplaintReveal] 敏感查看审计写入失败，拒绝返回", error);
    return NextResponse.json(
      {
        success: false,
        error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看敏感信息" },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { success: true, data: { ...result.data, sensitive: true } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
