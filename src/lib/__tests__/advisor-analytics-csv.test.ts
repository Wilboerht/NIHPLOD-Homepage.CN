import { describe, expect, it } from "vitest";
import {
  buildAdvisorAnalyticsCsv,
  buildAdvisorAnalyticsCsvFilename,
} from "@/lib/advisor-analytics-csv";
import type { AdvisorAnalytics } from "@/types/advisor-analytics";

const analytics: AdvisorAnalytics = {
  periodDays: 30,
  funnel: {
    days: 30,
    totalSessions: 500,
    reportCompleted: 400,
    resultViewed: 300,
    reportCompletionRate: 80,
    previous: {
      totalSessions: 400,
      reportCompleted: 360,
      resultViewed: 280,
      reportCompletionRate: 78,
    },
  },
  reportQuality: {
    days: 30,
    totalReports: 400,
    aiNarrative: 350,
    fallback: 50,
    fallbackRate: 12.5,
    avgDurationMs: 1200,
    previous: {
      totalReports: 380,
      aiNarrative: 342,
      fallback: 38,
      fallbackRate: 10,
      avgDurationMs: 1400,
    },
  },
  aiCosts: {
    period: "30d",
    days: 30,
    totalCost: 12.5,
    totalCalls: 100,
    failedCalls: 2,
    successRate: 90,
    avgDurationMs: 1000,
    previous: {
      totalCost: 10,
      totalCalls: 80,
      failedCalls: 1,
      successRate: 98,
      avgDurationMs: 900,
    },
  },
  thresholds: {
    fallbackRatePercent: 10,
    aiSuccessRatePercent: 95,
  },
  failed: [],
  generatedAt: "2026-12-06T08:00:00.000Z",
};

describe("advisor-analytics-csv", () => {
  it("导出当前/上期/变化与告警，并带 UTF-8 BOM", () => {
    const csv = buildAdvisorAnalyticsCsv(analytics, analytics.thresholds);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("测肤子站分析摘要");
    expect(csv).toContain("周期,近 30 天");
    expect(csv).toContain("转化漏斗,总会话,500,400,'+25.0%");
    expect(csv).toContain("报告质量,规则兜底率,12.5%,10.0%,'+2.5pp");
    expect(csv).toContain("AI 成本,成功率,90.0%,98.0%,'-8.0pp");
    expect(csv).toContain("告警,兜底偏高；成功率偏低");
  });

  it("没有上期数据时用 — 占位", () => {
    const csv = buildAdvisorAnalyticsCsv({
      ...analytics,
      funnel: { ...analytics.funnel!, previous: undefined },
    });
    expect(csv).toContain("转化漏斗,总会话,500,—,—");
  });

  it("文件名包含周期和日期", () => {
    const filename = buildAdvisorAnalyticsCsvFilename(30, new Date("2026-12-06T12:00:00.000Z"));
    expect(filename).toBe("advisor-analytics-30d-20261206.csv");
  });
});
