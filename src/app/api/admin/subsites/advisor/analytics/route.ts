import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { advisorRequest } from "@/lib/advisor-internal";
import { advisorAnalyticsSchema } from "@/lib/advisor-internal-schema";
import {
  parseAdvisorAnalyticsPeriod,
  type AdvisorAnalyticsPeriod,
} from "@/lib/advisor-analytics-period";
import { mapAdvisorDegradedReason } from "@/lib/advisor-degraded";
import { apiConsole } from "@/lib/logger";
import type { AdvisorAnalytics, AdvisorAnalyticsPayload } from "@/types/advisor-analytics";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const ANALYTICS_PATH = "/api/internal/admin/analytics";
const ANALYTICS_TIMEOUT_MS = 8000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

/**
 * 主站控制中台：测肤子站分析摘要（只读）
 * GET /api/admin/subsites/advisor/analytics?days=7|30|90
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

    const days = parseAdvisorAnalyticsPeriod(request.nextUrl.searchParams.get("days"));
    if (days === null) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "统计周期仅支持 7/30/90 天" } },
        { status: 400 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "advisor-analytics:read");
    if (rateLimitResponse) return rateLimitResponse;

    const result = await advisorRequest<{
      success?: boolean;
      data?: AdvisorAnalytics;
    }>(ANALYTICS_PATH, {
      timeoutMs: ANALYTICS_TIMEOUT_MS,
      query: { days: days satisfies AdvisorAnalyticsPeriod },
    });

    if (!result.ok) {
      apiConsole.warn("[AdminAdvisorAnalytics] 测肤子站不可用", {
        code: result.code,
        status: result.status,
        days,
      });
      const payload: AdvisorAnalyticsPayload = {
        analytics: null,
        degraded: true,
        reason: mapAdvisorDegradedReason(result.code, result.status),
      };
      return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
    }

    const parsed = advisorAnalyticsSchema.safeParse(result.data?.data);
    if (!parsed.success) {
      apiConsole.warn("[AdminAdvisorAnalytics] 子站返回结构异常", parsed.error.flatten());
      const payload: AdvisorAnalyticsPayload = {
        analytics: null,
        degraded: true,
        reason: "upstream_error",
      };
      return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
    }

    const analytics = parsed.data;
    if (
      analytics.reportQuality?.recentFallbacks &&
      (!hasAdminPermission(admin, "users:read") ||
        !hasAdminPermission(admin, "advisor:report:read"))
    ) {
      analytics.reportQuality = {
        ...analytics.reportQuality,
        recentFallbacks: undefined,
      };
    }

    const payload: AdvisorAnalyticsPayload = { analytics, degraded: false };
    return NextResponse.json({ success: true, data: payload }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminAdvisorAnalytics] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
