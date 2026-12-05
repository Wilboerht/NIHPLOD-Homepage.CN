import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { advisorRequest } from "@/lib/advisor-internal";
import { mapAdvisorDegradedReason } from "@/lib/advisor-degraded";
import { apiConsole } from "@/lib/logger";
import type { AdvisorAnalytics, AdvisorAnalyticsPayload } from "@/types/advisor-analytics";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const ANALYTICS_PATH = "/api/internal/admin/analytics";
const ANALYTICS_TIMEOUT_MS = 8000;

const funnelSchema = z.object({
  days: z.number(),
  totalSessions: z.number(),
  reportCompleted: z.number(),
  resultViewed: z.number(),
  reportCompletionRate: z.number(),
});

const reportQualitySchema = z.object({
  days: z.number(),
  totalReports: z.number(),
  aiNarrative: z.number(),
  fallback: z.number(),
  fallbackRate: z.number(),
  avgDurationMs: z.number(),
});

const aiCostSchema = z.object({
  period: z.string(),
  totalCost: z.number(),
  totalCalls: z.number(),
  failedCalls: z.number(),
  successRate: z.number(),
  avgDurationMs: z.number(),
});

const analyticsSchema = z.object({
  funnel: funnelSchema.nullable().catch(null),
  reportQuality: reportQualitySchema.nullable().catch(null),
  aiCosts: aiCostSchema.nullable().catch(null),
  failed: z.array(z.enum(["funnel", "reportQuality", "aiCosts"])).catch([]),
  generatedAt: z.string(),
});

/**
 * 主站控制中台：测肤子站分析摘要（只读）
 * GET /api/admin/subsites/advisor/analytics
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

    const rateLimitResponse = await checkAdminRateLimit(request, "advisor-analytics:read");
    if (rateLimitResponse) return rateLimitResponse;

    const result = await advisorRequest<{
      success?: boolean;
      data?: AdvisorAnalytics;
    }>(ANALYTICS_PATH, { timeoutMs: ANALYTICS_TIMEOUT_MS });

    if (!result.ok) {
      apiConsole.warn("[AdminAdvisorAnalytics] 测肤子站不可用", {
        code: result.code,
        status: result.status,
      });
      const payload: AdvisorAnalyticsPayload = {
        analytics: null,
        degraded: true,
        reason: mapAdvisorDegradedReason(result.code, result.status),
      };
      return NextResponse.json(
        { success: true, data: payload },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const parsed = analyticsSchema.safeParse(result.data?.data);
    if (!parsed.success) {
      apiConsole.warn("[AdminAdvisorAnalytics] 子站返回结构异常", parsed.error.flatten());
      const payload: AdvisorAnalyticsPayload = {
        analytics: null,
        degraded: true,
        reason: "upstream_error",
      };
      return NextResponse.json(
        { success: true, data: payload },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const payload: AdvisorAnalyticsPayload = { analytics: parsed.data, degraded: false };
    return NextResponse.json(
      { success: true, data: payload },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    apiConsole.error("[AdminAdvisorAnalytics] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
