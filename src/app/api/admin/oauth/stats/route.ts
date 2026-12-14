/**
 * SSO 概览统计 API
 * GET /api/admin/oauth/stats             — 读缓存（60s，事件写入时会按 tag 失效）
 * GET /api/admin/oauth/stats?refresh=1   — 跳过缓存，强制实时聚合
 *
 * 返回：活跃客户端/会话/刷新令牌、今日/本周/本月事件量、授权成功率与样本量、
 * 事件类型分布、近 7 日成功/失败趋势、Client 维度运行状况与最近失败事件
 * 权限：需 sso:read
 */
import { NextRequest, NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { apiConsole } from "@/lib/logger";
import { getSsoStatsDetail } from "@/lib/sso-overview";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
} as const;

const STATS_REVALIDATE_SECONDS = 60;

const getCachedSsoStatsDetail = unstable_cache(
  async () => getSsoStatsDetail(),
  ["admin-oauth-stats-detail-v1"],
  { revalidate: STATS_REVALIDATE_SECONDS, tags: ["admin-sso-stats"] }
);

export async function GET(request: NextRequest) {
  try {
    // 先鉴权后限流：未认证请求不消耗已登录管理员共用的限流桶
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;
    if (!hasAdminPermission(admin, "sso:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：SSO 统计查看" } },
        { status: 403 }
      );
    }

    // 手动刷新绕过缓存；日常加载命中 60s 缓存，避免每次进页都跑全量聚合
    const refresh = request.nextUrl.searchParams.get("refresh") === "1";
    const data = refresh ? await getSsoStatsDetail() : await getCachedSsoStatsDetail();

    return NextResponse.json({ success: true, data }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminOAuthStats] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
