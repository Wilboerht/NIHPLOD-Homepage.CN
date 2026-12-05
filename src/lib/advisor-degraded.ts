import type { AdvisorDashboardDegradedReason } from "@/types/advisor-dashboard";

/** 主站控制中台展示的测肤子站降级原因文案（概览与分析摘要共用） */
export const ADVISOR_DEGRADED_MESSAGES: Record<AdvisorDashboardDegradedReason, string> = {
  not_configured: "未配置测肤子站内部接口密钥",
  unauthorized: "主站与测肤子站之间的内部鉴权失败",
  rate_limited: "测肤子站请求过于频繁，请稍后重试",
  upstream_error: "测肤子站暂时不可用",
};

/** 把子站内部接口的失败响应映射为前端可展示的降级原因 */
export function mapAdvisorDegradedReason(
  code: string,
  status: number
): AdvisorDashboardDegradedReason {
  if (code === "NOT_CONFIGURED") return "not_configured";
  if (code === "UNAUTHORIZED") return "unauthorized";
  if (status === 429) return "rate_limited";
  return "upstream_error";
}
