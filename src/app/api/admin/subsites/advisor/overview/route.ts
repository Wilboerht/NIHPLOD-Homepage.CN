import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { advisorRequest } from "@/lib/advisor-internal";
import { mapAdvisorDegradedReason } from "@/lib/advisor-degraded";
import { apiConsole } from "@/lib/logger";
import type { AdvisorDashboardPayload, AdvisorSubsiteDashboard } from "@/types/advisor-dashboard";

export const dynamic = "force-dynamic";

const DASHBOARD_PATH = "/api/internal/admin/dashboard";
const DASHBOARD_TIMEOUT_MS = 4000;

const costPairSchema = z.object({
  dailyTokens: z.number(),
  dailyCost: z.number(),
  monthlyTokens: z.number(),
  monthlyCost: z.number(),
});

const dashboardSchema = z.object({
  overview: z.object({
    totalUsers: z.number(),
    totalProducts: z.number(),
    totalSessions: z.number(),
    completedSessions: z.number(),
    todaySessions: z.number(),
    todayCompletions: z.number(),
    completionRate: z.number(),
  }),
  skinTypeDistribution: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      value: z.number(),
      fill: z.string(),
    })
  ),
  weeklyGrowth: z.array(
    z.object({
      day: z.string(),
      started: z.number(),
      completed: z.number(),
    })
  ),
  health: z
    .object({
      budget: costPairSchema,
      usage: costPairSchema,
      dailyUsagePercent: z.number(),
      monthlyUsagePercent: z.number(),
      exhausted: z.boolean(),
      exhaustedReason: z.string().nullable(),
      circuits: z.array(
        z.object({
          service: z.string(),
          state: z.string(),
          failureCount: z.number(),
          isBlocked: z.boolean(),
        })
      ),
      status: z.enum(["healthy", "warning", "critical"]),
    })
    .nullable(),
  generatedAt: z.string(),
});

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
      return NextResponse.json({ success: true, data: payload });
    }

    const parsed = dashboardSchema.safeParse(result.data?.data);
    if (!parsed.success) {
      apiConsole.warn("[AdminAdvisorDashboard] 子站返回结构异常", parsed.error.flatten());
      const payload: AdvisorDashboardPayload = {
        dashboard: null,
        degraded: true,
        reason: "upstream_error",
      };
      return NextResponse.json({ success: true, data: payload });
    }

    const payload: AdvisorDashboardPayload = { dashboard: parsed.data, degraded: false };
    return NextResponse.json({ success: true, data: payload });
  } catch (error) {
    apiConsole.error("[AdminAdvisorDashboard] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
