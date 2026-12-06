/**
 * 仪表盘视图：URL `?tab=` 驱动，默认「概览」。
 * 概览只保留告警/待办/KPI/近 7 日趋势，保证常规屏幕一屏可见；
 * 分布与年度日历放在「洞察」，Owner 治理与最近留言放在「治理」。
 */
export const DASHBOARD_VIEWS = ["overview", "insights", "governance"] as const;

export type DashboardView = (typeof DASHBOARD_VIEWS)[number];

export const DASHBOARD_VIEW_LABELS: Record<DashboardView, string> = {
  overview: "概览",
  insights: "洞察",
  governance: "治理",
};

export function parseDashboardView(value: string | undefined | null): DashboardView {
  return value === "insights" || value === "governance" ? value : "overview";
}
