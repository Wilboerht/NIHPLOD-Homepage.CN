/**
 * OAuth 2.0 兑换物流轨迹端点
 * GET /api/oauth/points/redemptions/[id]/tracking - 本人兑换记录的物流轨迹
 *
 * 与主站会话路由（/api/user/points/redemptions/[id]/tracking）共用数据操作核心。
 * 要求 scope 含 membership。
 */
import { NextRequest, NextResponse } from "next/server";
import { getOAuthCorsHeaders } from "@/lib/oauth-cors";
import { authenticateOAuthUserRequest, checkOAuthUserRateLimit } from "@/lib/oauth-user-auth";
import { decorateOAuthResponse } from "@/lib/oauth-resource-auth";
import { getRedemptionTrackingResponse } from "@/lib/points-mall-api";
import { isOAuthClientAllowed } from "@/lib/oauth-constants";
import { apiConsole } from "@/lib/logger";

type RouteContext = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const auth = await authenticateOAuthUserRequest(request, "GET", {
      scope: "membership",
      action: "points_tracking",
    });
    if (!auth.ok) return auth.response;

    // 物流轨迹属履约 PII：与兑换列表/详情/售后保持同一客户端准入策略
    if (
      !isOAuthClientAllowed("OAUTH_MALL_PII_ALLOWED_CLIENTS", auth.payload.client_id, [
        "wechat-mp-points",
      ])
    ) {
      return auth.resJson(
        { error: "insufficient_scope", error_description: "该客户端未被允许读取兑换物流信息" },
        403
      );
    }

    if (!(await checkOAuthUserRateLimit(auth.payload.id, 20))) {
      return auth.resJson(
        { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
        429
      );
    }

    const { id } = await context.params;
    return decorateOAuthResponse(
      await getRedemptionTrackingResponse(auth.payload.id, id),
      auth.corsHeaders
    );
  } catch (error) {
    apiConsole.error("[OAuth PointTracking] 异常:", error);
    return NextResponse.json(
      { error: "server_error", error_description: "服务器内部错误" },
      { status: 500 }
    );
  }
}

export async function OPTIONS(request: NextRequest) {
  const corsHeaders = await getOAuthCorsHeaders(request);
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
