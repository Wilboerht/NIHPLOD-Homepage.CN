import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { baActorRequest } from "@/lib/ba-certificate-proxy";
import { mapBaError } from "@/lib/ba-complaints";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";

export const dynamic = "force-dynamic";

interface ResetEmergencyPasswordData {
  username: string;
  password: string;
  tokenVersion: number;
}

function jsonError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * 主站 BA 看板：重置 BA 应急账号密码
 * POST /api/admin/subsites/ba/emergency-account/reset-password
 *
 * 权限：ba:admin（owner 天然拥有）+ step-up TOTP；
 * 新密码由 BA 生成，只在本次响应返回一次，主站不落库、不写日志。
 * 审计在调用 BA 前严格预写（fail-closed），写入失败时不返回新密码。
 */
export async function POST(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) return jsonError("UNAUTHORIZED", "未授权管理员访问", 401);
  if (!hasAdminPermission(admin, "ba:admin")) {
    return jsonError("FORBIDDEN", "仅 BA 超级管理员可以重置应急密码", 403);
  }

  const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rateLimitResponse) return rateLimitResponse;

  const stepUpResponse = await requireAdminStepUp(request, admin);
  if (stepUpResponse) return stepUpResponse;

  const auditId = await beginAuditLog({
    action: "ba_emergency_password_reset",
    targetType: "ba_emergency_account",
    targetLabel: "emergency-account",
    detail: { reset: true },
    ...adminAuditContext(admin, request, { authMethod: "step_up" }),
  });
  if (!auditId) {
    return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，已拒绝重置应急密码", 503);
  }

  const result = await baActorRequest<ResetEmergencyPasswordData>(
    admin,
    "/api/internal/admin/emergency-account/reset-password",
    {
      method: "POST",
      body: {},
      timeoutMs: 8000,
    }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { errorCode: result.code });
    return mapBaError(result);
  }

  await finishAuditLog(
    auditId,
    "SUCCESS",
    { tokenVersion: result.data.tokenVersion },
    result.data.username
  );

  return NextResponse.json(
    { success: true, data: result.data },
    { headers: { "Cache-Control": "no-store" } }
  );
}
