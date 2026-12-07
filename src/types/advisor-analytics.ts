import type { AdvisorDashboardDegradedReason } from "./advisor-dashboard";

export type AdvisorAnalyticsSection = "funnel" | "reportQuality" | "aiCosts";

export interface AdvisorFunnelValues {
  totalSessions: number;
  reportCompleted: number;
  resultViewed: number;
  reportCompletionRate: number;
}

export interface AdvisorFunnelSummary extends AdvisorFunnelValues {
  days: number;
  previous?: AdvisorFunnelValues;
}

export interface AdvisorReportQualityValues {
  totalReports: number;
  aiNarrative: number;
  fallback: number;
  fallbackRate: number;
  avgDurationMs: number;
}

export interface AdvisorRecentFallback {
  sessionId: string;
  userId: string | null;
  model?: string | null;
  fallbackReason?: string | null;
  diagnosisFindingCount?: number;
  issueCount?: number;
  durationMs?: number | null;
  createdAt: string;
}

export interface AdvisorReportQualitySummary extends AdvisorReportQualityValues {
  days: number;
  previous?: AdvisorReportQualityValues;
  recentFallbacks?: AdvisorRecentFallback[];
}

export interface AdvisorAICostValues {
  totalCost: number;
  totalCalls: number;
  failedCalls: number;
  successRate: number;
  avgDurationMs: number;
}

export interface AdvisorAICostSummary extends AdvisorAICostValues {
  period: string;
  days?: number;
  previous?: AdvisorAICostValues & { period?: string; days?: number };
}

export interface AdvisorAnalyticsThresholds {
  fallbackRatePercent: number;
  aiSuccessRatePercent: number;
}

export interface AdvisorAnalytics {
  periodDays?: number;
  funnel: AdvisorFunnelSummary | null;
  reportQuality: AdvisorReportQualitySummary | null;
  aiCosts: AdvisorAICostSummary | null;
  thresholds?: AdvisorAnalyticsThresholds;
  failed: AdvisorAnalyticsSection[];
  generatedAt: string;
}

export interface AdvisorAnalyticsPayload {
  analytics: AdvisorAnalytics | null;
  degraded: boolean;
  reason?: AdvisorDashboardDegradedReason;
}
