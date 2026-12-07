import { escapeCSV } from "./csv";
import type {
  AdvisorAICostSummary,
  AdvisorAnalytics,
  AdvisorAnalyticsThresholds,
  AdvisorFunnelSummary,
  AdvisorReportQualitySummary,
} from "@/types/advisor-analytics";

function formatCount(value: number): string {
  return Math.round(value).toLocaleString("zh-CN");
}

function formatRate(value: number): string {
  return `${value.toFixed(1)}%`;
}

function formatMoney(value: number): string {
  return `¥${value.toFixed(2)}`;
}

function formatDuration(value: number): string {
  return value > 0 ? `${(value / 1000).toFixed(1)}s` : "—";
}

function relativeChange(current: number, previous: number | undefined): string {
  if (previous === undefined) return "—";
  if (previous === 0) return current === 0 ? "持平" : "新增";
  const diff = ((current - previous) / previous) * 100;
  return `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}%`;
}

function pointChange(current: number, previous: number | undefined): string {
  if (previous === undefined) return "—";
  const diff = current - previous;
  return `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}pp`;
}

function row(section: string, metric: string, current: string, previous: string, change: string) {
  return [section, metric, current, previous, change].map(escapeCSV).join(",");
}

function funnelRows(summary: AdvisorFunnelSummary): string[] {
  const previous = summary.previous;
  return [
    row(
      "转化漏斗",
      "总会话",
      formatCount(summary.totalSessions),
      previous ? formatCount(previous.totalSessions) : "—",
      relativeChange(summary.totalSessions, previous?.totalSessions)
    ),
    row(
      "转化漏斗",
      "完成报告",
      formatCount(summary.reportCompleted),
      previous ? formatCount(previous.reportCompleted) : "—",
      relativeChange(summary.reportCompleted, previous?.reportCompleted)
    ),
    row(
      "转化漏斗",
      "查看报告",
      formatCount(summary.resultViewed),
      previous ? formatCount(previous.resultViewed) : "—",
      relativeChange(summary.resultViewed, previous?.resultViewed)
    ),
    row(
      "转化漏斗",
      "报告完成率",
      formatRate(summary.reportCompletionRate),
      previous ? formatRate(previous.reportCompletionRate) : "—",
      pointChange(summary.reportCompletionRate, previous?.reportCompletionRate)
    ),
  ];
}

function qualityRows(summary: AdvisorReportQualitySummary): string[] {
  const previous = summary.previous;
  const narrativeRate =
    summary.totalReports > 0 ? (summary.aiNarrative / summary.totalReports) * 100 : 0;
  const previousNarrativeRate =
    previous && previous.totalReports > 0
      ? (previous.aiNarrative / previous.totalReports) * 100
      : previous
        ? 0
        : undefined;
  return [
    row(
      "报告质量",
      "报告总数",
      formatCount(summary.totalReports),
      previous ? formatCount(previous.totalReports) : "—",
      relativeChange(summary.totalReports, previous?.totalReports)
    ),
    row(
      "报告质量",
      "AI 文案占比",
      formatRate(narrativeRate),
      previous ? formatRate(previousNarrativeRate ?? 0) : "—",
      pointChange(narrativeRate, previousNarrativeRate)
    ),
    row(
      "报告质量",
      "规则兜底率",
      formatRate(summary.fallbackRate),
      previous ? formatRate(previous.fallbackRate) : "—",
      pointChange(summary.fallbackRate, previous?.fallbackRate)
    ),
    row(
      "报告质量",
      "平均耗时",
      formatDuration(summary.avgDurationMs),
      previous ? formatDuration(previous.avgDurationMs) : "—",
      relativeChange(summary.avgDurationMs, previous?.avgDurationMs)
    ),
  ];
}

function costRows(summary: AdvisorAICostSummary): string[] {
  const previous = summary.previous;
  return [
    row(
      "AI 成本",
      "总费用",
      formatMoney(summary.totalCost),
      previous ? formatMoney(previous.totalCost) : "—",
      relativeChange(summary.totalCost, previous?.totalCost)
    ),
    row(
      "AI 成本",
      "调用次数",
      formatCount(summary.totalCalls),
      previous ? formatCount(previous.totalCalls) : "—",
      relativeChange(summary.totalCalls, previous?.totalCalls)
    ),
    row(
      "AI 成本",
      "失败次数",
      formatCount(summary.failedCalls),
      previous ? formatCount(previous.failedCalls) : "—",
      relativeChange(summary.failedCalls, previous?.failedCalls)
    ),
    row(
      "AI 成本",
      "成功率",
      formatRate(summary.successRate),
      previous ? formatRate(previous.successRate) : "—",
      pointChange(summary.successRate, previous?.successRate)
    ),
  ];
}

export function buildAdvisorAnalyticsCsv(
  analytics: AdvisorAnalytics,
  thresholds?: AdvisorAnalyticsThresholds
): string {
  const periodDays = analytics.periodDays ?? analytics.funnel?.days ?? 30;
  const lines: string[] = [
    ["测肤子站分析摘要"].map(escapeCSV).join(","),
    ["周期", `近 ${periodDays} 天`, "生成时间", analytics.generatedAt].map(escapeCSV).join(","),
    [
      "阈值",
      `兜底率 > ${thresholds?.fallbackRatePercent ?? 10}%`,
      "AI 成功率",
      `< ${thresholds?.aiSuccessRatePercent ?? 95}%`,
    ]
      .map(escapeCSV)
      .join(","),
  ];

  const warnings: string[] = [];
  if (
    analytics.reportQuality &&
    analytics.reportQuality.fallbackRate > (thresholds?.fallbackRatePercent ?? 10)
  ) {
    warnings.push("兜底偏高");
  }
  if (
    analytics.aiCosts &&
    analytics.aiCosts.successRate < (thresholds?.aiSuccessRatePercent ?? 95)
  ) {
    warnings.push("成功率偏低");
  }
  if (warnings.length > 0) {
    lines.push(["告警", warnings.join("；")].map(escapeCSV).join(","));
  }
  if (analytics.failed.length > 0) {
    lines.push(["不可用板块", analytics.failed.join("；")].map(escapeCSV).join(","));
  }

  lines.push("", ["区块", "指标", "当前", "上期", "变化"].map(escapeCSV).join(","));

  if (analytics.funnel) lines.push(...funnelRows(analytics.funnel));
  if (analytics.reportQuality) lines.push(...qualityRows(analytics.reportQuality));
  if (analytics.aiCosts) lines.push(...costRows(analytics.aiCosts));

  return `\uFEFF${lines.join("\n")}\n`;
}

export function buildAdvisorAnalyticsCsvFilename(periodDays: number, now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  return `advisor-analytics-${periodDays}d-${date}.csv`;
}
