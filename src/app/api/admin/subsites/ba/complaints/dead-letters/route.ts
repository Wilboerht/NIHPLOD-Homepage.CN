import { NextRequest, NextResponse } from "next/server";
import { readJsonBodyCappedOrNull } from "@/lib/request-body";
import { z } from "zod";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { canReadBaComplaints, hasAdminPermission } from "@/lib/admin-permissions";
import { baInternalRequest } from "@/lib/ba-internal";
import { baActorRequest } from "@/lib/ba-certificate-proxy";
import { mapBaError } from "@/lib/ba-complaints";
import { createAuditLog } from "@/lib/audit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const retrySchema = z.object({ id: z.string().uuid() });

function jsonError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!canReadBaComplaints(admin)) return jsonError("FORBIDDEN", "无权限查看 BA 举报", 403);
  const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  const result = await baInternalRequest("/api/internal/admin/complaints/dead-letters");
  if (!result.ok) return mapBaError(result);
  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!hasAdminPermission(admin, "ba:complaints:write")) {
    return jsonError("FORBIDDEN", "无权限处理 BA 举报", 403);
  }
  const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  let body: unknown;
  try {
    body = await readJsonBodyCappedOrNull(request);
  } catch {
    return jsonError("INVALID_REQUEST", "请求体格式错误", 400);
  }
  const parsed = retrySchema.safeParse(body);
  if (!parsed.success) return jsonError("INVALID_PARAMS", "无效的举报 ID", 400);

  const result = await baActorRequest<{ id: string; sent: boolean }>(
    admin,
    "/api/internal/admin/complaints/dead-letters",
    { method: "POST", body: parsed.data }
  );
  if (!result.ok) return mapBaError(result);

  await createAuditLog({
    action: "ba_complaint_alert_manual_retry",
    targetType: "ba_complaint",
    targetId: parsed.data.id,
    detail: { sent: result.data.sent },
    actorType: "ADMIN",
    actorEmail: admin.email,
    actorName: admin.name,
    actorRole: admin.role,
    adminId: admin.id,
    request,
  }).catch((error) => logger.error("[BAComplaint] 手动重试审计失败", { error: String(error) }));

  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}
