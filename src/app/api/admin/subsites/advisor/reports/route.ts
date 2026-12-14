import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { advisorRequest } from "@/lib/advisor-internal";
import { apiConsole } from "@/lib/logger";
import type { AdvisorGlobalReportListPayload } from "@/types/advisor-report";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const LIST_PATH = "/api/internal/admin/reports";
const LIST_TIMEOUT_MS = 8000;
const DAYS_VALUES = new Set(["7", "30", "90", "all"]);

/**
 * 主站控制中台：跨用户测肤报告列表。
 * GET /api/admin/subsites/advisor/reports?q=&days=7|30|90|all&source=all|ai|fallback&page=&limit=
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

    if (
      !hasAdminPermission(admin, "users:read") ||
      !hasAdminPermission(admin, "advisor:report:read")
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：测肤报告" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "advisor-report:list-all");
    if (rateLimitResponse) return rateLimitResponse;

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") || "").trim().slice(0, 64);
    const days = searchParams.get("days") || "30";
    if (!DAYS_VALUES.has(days)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "统计周期无效" } },
        { status: 400 }
      );
    }

    const source = searchParams.get("source") || "all";
    if (!["all", "ai", "fallback"].includes(source)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "来源筛选无效" } },
        { status: 400 }
      );
    }

    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20));

    const result = await advisorRequest<{
      success?: boolean;
      data?: AdvisorGlobalReportListPayload;
    }>(LIST_PATH, {
      query: { q, days, source, page, limit },
      signQuery: true,
      timeoutMs: LIST_TIMEOUT_MS,
    });

    if (!result.ok) {
      apiConsole.warn("[AdminAdvisorReportList] 获取失败", {
        code: result.code,
        status: result.status,
      });
      const status = result.status === 429 ? 429 : 502;
      return NextResponse.json(
        {
          success: false,
          error: {
            code: status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
            message: status === 429 ? "请求过于频繁，请稍后重试" : "测肤子站暂时不可用，请稍后重试",
          },
        },
        { status }
      );
    }

    const data = result.data?.data;
    if (!data || !Array.isArray(data.reports) || !data.pagination) {
      apiConsole.warn("[AdminAdvisorReportList] 返回结构异常");
      return NextResponse.json(
        { success: false, error: { code: "UPSTREAM_ERROR", message: "测肤子站返回异常" } },
        { status: 502 }
      );
    }

    return NextResponse.json({ success: true, data });
  } catch (error) {
    apiConsole.error("[AdminAdvisorReportList] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
