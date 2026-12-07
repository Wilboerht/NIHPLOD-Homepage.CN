import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { advisorRequest } from "@/lib/advisor-internal";
import { advisorDashboardSchema } from "@/lib/advisor-internal-schema";
import { mapAdvisorDegradedReason } from "@/lib/advisor-degraded";
import { apiConsole } from "@/lib/logger";
import type { AdvisorDashboardPayload, AdvisorSubsiteDashboard } from "@/types/advisor-dashboard";

export const dynamic = "force-dynamic";

const DASHBOARD_PATH = "/api/internal/admin/dashboard";
const DASHBOARD_TIMEOUT_MS = 4000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * 主站控制中台：测肤子站概览（只读）
 * GET /api/admin/subsites/advisor/overview
 */
export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "advisor:stats:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：测肤子站概览" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "advisor-dashboard:read");
    if (rateLimitResponse) return rateLimitResponse;

    const result = await advisorRequest<{
      success?: boolean;
      data?: AdvisorSubsiteDashboard;
    }>(DASHBOARD_PATH, { timeoutMs: DASHBOARD_TIMEOUT_MS });

    if (!result.ok) {
      apiConsole.warn("[AdminAdvisorDashboard] 测肤子站不可用", {
        code: result.code,
        status: result.status,
      });
      const payload: AdvisorDashboardPayload = {
        dashboard: null,
        degraded: true,
        reason: mapAdvisorDegradedReason(result.code, result.status),
      };
      return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
    }

    const parsed = advisorDashboardSchema.safeParse(result.data?.data);
    if (!parsed.success) {
      apiConsole.warn("[AdminAdvisorDashboard] 子站返回结构异常", parsed.error.flatten());
      const payload: AdvisorDashboardPayload = {
        dashboard: null,
        degraded: true,
        reason: "upstream_error",
      };
      return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
    }

    const payload: AdvisorDashboardPayload = { dashboard: parsed.data, degraded: false };
    return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminAdvisorDashboard] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
