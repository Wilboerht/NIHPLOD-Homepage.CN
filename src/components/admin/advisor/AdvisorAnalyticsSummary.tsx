"use client";
import { Skeleton } from "@/components/ui/Skeleton";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  Download,
  ExternalLink,
  Filter,
  RefreshCw,
} from "lucide-react";
import { apiGet } from "@/lib/api-client";
import { formatDateTime, formatMonthDayTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";
import { ADVISOR_DEGRADED_MESSAGES } from "@/lib/advisor-degraded";
import { downloadTextFile } from "@/lib/client-download";
import {
  buildAdvisorAnalyticsCsv,
  buildAdvisorAnalyticsCsvFilename,
} from "@/lib/advisor-analytics-csv";
import {
  ADVISOR_ANALYTICS_PERIODS,
  advisorAnalyticsPeriodLabel,
  advisorAnalyticsPeriodToCostQuery,
  parseAdvisorAnalyticsPeriod,
  type AdvisorAnalyticsPeriod,
} from "@/lib/advisor-analytics-period";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { PanelCard } from "@/components/admin/PanelCard";
import { SectionHeading } from "@/components/admin/SectionHeading";
import { SummaryModalCard } from "@/components/admin/SummaryModalCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import type {
  AdvisorAICostSummary,
  AdvisorAnalyticsPayload,
  AdvisorFunnelSummary,
  AdvisorReportQualitySummary,
} from "@/types/advisor-analytics";
import { Alert } from "../Alert";

function requestAnalytics(days: AdvisorAnalyticsPeriod): Promise<AdvisorAnalyticsPayload> {
  return apiGet<AdvisorAnalyticsPayload>("/api/admin/subsites/advisor/analytics", { days });
}

function formatCount(value: number): string {
  return value.toLocaleString("zh-CN");
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function formatMoney(value: number): string {
  return `¥${value.toFixed(2)}`;
}

function formatDuration(value: number): string {
  return value > 0 ? `${(value / 1000).toFixed(1)}s` : "—";
}

type MetricTrendTone = "good" | "bad" | "neutral";

interface SummaryMetric {
  label: string;
  value: string;
  description?: string;
  /** 上一同长度周期数值（已格式化） */
  previous?: string;
  delta?: { label: string; tone: MetricTrendTone };
}

const deltaToneCls: Record<MetricTrendTone, string> = {
  good: "text-status-success-strong",
  bad: "text-status-danger-fg",
  neutral: "text-ink-muted",
};

function buildMetricDelta(
  current: number,
  previous: number | undefined,
  options: {
    mode: "percent" | "points";
    direction: "up-good" | "up-bad" | "neutral";
  }
): SummaryMetric["delta"] {
  if (previous === undefined) return undefined;

  if (options.mode === "percent" && previous === 0) {
    if (current === 0) return undefined;
    return {
      label: "新增",
      tone:
        options.direction === "up-bad"
          ? "bad"
          : options.direction === "neutral"
            ? "neutral"
            : "good",
    };
  }

  const diff = current - previous;
  const label =
    options.mode === "points"
      ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}pp`
      : `${diff >= 0 ? "+" : ""}${((diff / previous) * 100).toFixed(1)}%`;
  const significant =
    options.mode === "points" ? Math.abs(diff) >= 1 : Math.abs((diff / previous) * 100) >= 1;
  if (!significant) return undefined;

  const tone: MetricTrendTone =
    options.direction === "neutral"
      ? "neutral"
      : diff > 0 === (options.direction === "up-good")
        ? "good"
        : "bad";

  return { label, tone };
}

function SummaryCard({
  title,
  summary,
  icon,
  metrics,
  href,
  canOpenAdvisor,
  unavailable,
  warning,
  compareDays,
  updatedAt,
  onRetry,
}: {
  title: string;
  summary: string;
  icon: ReactNode;
  metrics: SummaryMetric[];
  href: string;
  canOpenAdvisor: boolean;
  unavailable: boolean;
  warning?: string;
  compareDays: number;
  updatedAt?: string;
  onRetry: () => void;
}) {
  return (
    <SummaryModalCard
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-brand-primary [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
          <span className="truncate">{title}</span>
          {warning && (
            <Badge variant="warning" size="sm">
              {warning}
            </Badge>
          )}
        </span>
      }
      summary={summary}
      modalTitle={title}
      modalDescription={warning ? `${warning} · ${summary}` : summary}
      modalSize="md"
      className="flex h-full flex-col"
    >
      <div className="space-y-3">
        {unavailable ? (
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs text-ink-muted">
              <AlertTriangle className="h-3.5 w-3.5 text-status-warning-fg" />
              暂不可用
            </p>
            <Button size="sm" variant="ghost" onClick={onRetry}>
              重试
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-ink-muted">
              <span>对比上一同长度周期（{compareDays} 天）</span>
              {updatedAt && (
                <span title={formatDateTime(updatedAt)}>
                  更新于 {formatMonthDayTime(updatedAt)}
                </span>
              )}
            </div>
            <dl className="grid grid-cols-1 gap-px border border-line bg-line sm:grid-cols-2">
              {metrics.map((metric) => (
                <div key={metric.label} className="min-w-0 space-y-1 bg-surface p-3">
                  <dt className="truncate text-xs text-ink-muted">{metric.label}</dt>
                  <dd className="text-lg font-semibold tabular-nums tracking-tight text-ink">
                    {metric.value}
                  </dd>
                  {metric.description && (
                    <dd className="truncate text-xs text-ink-muted">{metric.description}</dd>
                  )}
                  <dd
                    className={cn(
                      "text-xs tabular-nums",
                      metric.delta ? deltaToneCls[metric.delta.tone] : "text-ink-muted"
                    )}
                    title={metric.delta ? `较上一同长度周期 ${metric.delta.label}` : undefined}
                  >
                    {metric.previous ? `上期 ${metric.previous} · ` : ""}
                    {metric.delta
                      ? `较上期 ${metric.delta.label}`
                      : metric.previous
                        ? "较上期无显著变化"
                        : "较上期 —"}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}

        <div className={cn("border-t border-line pt-3", canOpenAdvisor && "flex justify-end")}>
          {canOpenAdvisor ? (
            <a
              href={buildAdvisorAdminLink(href)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
            >
              查看完整数据
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : (
            <span className="text-xs text-ink-muted">需要测肤子站访问权限查看详情</span>
          )}
        </div>
      </div>
    </SummaryModalCard>
  );
}

function SummarySkeleton({ count = 3 }: { count?: number }) {
  return (
    <div
      className={cn("grid items-stretch gap-3", count > 3 ? "lg:grid-cols-4" : "lg:grid-cols-3")}
      aria-busy="true"
    >
      {Array.from({ length: count }).map((_, index) => (
        <PanelCard key={index} padding="sm" className="h-full">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <Skeleton className="h-4 w-4 rounded bg-surface-hover" />
                <Skeleton className="h-4 w-20 rounded bg-surface-hover" />
              </div>
              <Skeleton className="h-3 w-48 rounded bg-surface-muted" />
            </div>
            <Skeleton className="h-3 w-12 rounded bg-surface-hover" />
          </div>
        </PanelCard>
      ))}
    </div>
  );
}

function buildFunnelMetrics(summary: AdvisorFunnelSummary): SummaryMetric[] {
  const previous = summary.previous;
  return [
    {
      label: "总会话",
      value: formatCount(summary.totalSessions),
      description: `近 ${summary.days} 天`,
      previous: previous ? formatCount(previous.totalSessions) : undefined,
      delta: buildMetricDelta(summary.totalSessions, previous?.totalSessions, {
        mode: "percent",
        direction: "neutral",
      }),
    },
    {
      label: "完成报告",
      value: formatCount(summary.reportCompleted),
      description: "已生成完整报告",
      previous: previous ? formatCount(previous.reportCompleted) : undefined,
      delta: buildMetricDelta(summary.reportCompleted, previous?.reportCompleted, {
        mode: "percent",
        direction: "up-good",
      }),
    },
    {
      label: "查看报告",
      value: formatCount(summary.resultViewed),
      description: "已查看结果页",
      previous: previous ? formatCount(previous.resultViewed) : undefined,
      delta: buildMetricDelta(summary.resultViewed, previous?.resultViewed, {
        mode: "percent",
        direction: "up-good",
      }),
    },
    {
      label: "报告完成率",
      value: formatPercent(summary.reportCompletionRate),
      description: "完成报告 / 总会话",
      previous: previous ? formatPercent(previous.reportCompletionRate) : undefined,
      delta: buildMetricDelta(summary.reportCompletionRate, previous?.reportCompletionRate, {
        mode: "points",
        direction: "up-good",
      }),
    },
  ];
}

function buildReportQualityMetrics(summary: AdvisorReportQualitySummary): SummaryMetric[] {
  const previous = summary.previous;
  const currentNarrativeRate =
    summary.totalReports > 0
      ? Math.round((summary.aiNarrative / summary.totalReports) * 1000) / 10
      : 0;
  const previousNarrativeRate =
    previous && previous.totalReports > 0
      ? Math.round((previous.aiNarrative / previous.totalReports) * 1000) / 10
      : previous
        ? 0
        : undefined;

  return [
    {
      label: "报告总数",
      value: formatCount(summary.totalReports),
      description: `近 ${summary.days} 天`,
      previous: previous ? formatCount(previous.totalReports) : undefined,
      delta: buildMetricDelta(summary.totalReports, previous?.totalReports, {
        mode: "percent",
        direction: "neutral",
      }),
    },
    {
      label: "AI 文案",
      value: formatPercent(currentNarrativeRate),
      description: `${formatCount(summary.aiNarrative)} 份`,
      previous:
        previousNarrativeRate !== undefined ? formatPercent(previousNarrativeRate) : undefined,
      delta: buildMetricDelta(currentNarrativeRate, previousNarrativeRate, {
        mode: "points",
        direction: "up-good",
      }),
    },
    {
      label: "规则兜底",
      value: formatPercent(summary.fallbackRate),
      description: `${formatCount(summary.fallback)} 份`,
      previous: previous ? formatPercent(previous.fallbackRate) : undefined,
      delta: buildMetricDelta(summary.fallbackRate, previous?.fallbackRate, {
        mode: "points",
        direction: "up-bad",
      }),
    },
    {
      label: "平均耗时",
      value: formatDuration(summary.avgDurationMs),
      description: "报告生成总耗时",
      previous: previous ? formatDuration(previous.avgDurationMs) : undefined,
      delta: buildMetricDelta(summary.avgDurationMs, previous?.avgDurationMs, {
        mode: "percent",
        direction: "up-bad",
      }),
    },
  ];
}

function buildAICostMetrics(summary: AdvisorAICostSummary): SummaryMetric[] {
  const previous = summary.previous;
  return [
    {
      label: "总费用",
      value: formatMoney(summary.totalCost),
      description: "AI 调用费用",
      previous: previous ? formatMoney(previous.totalCost) : undefined,
      delta: buildMetricDelta(summary.totalCost, previous?.totalCost, {
        mode: "percent",
        direction: "up-bad",
      }),
    },
    {
      label: "调用次数",
      value: formatCount(summary.totalCalls),
      description: "AI 请求总数",
      previous: previous ? formatCount(previous.totalCalls) : undefined,
      delta: buildMetricDelta(summary.totalCalls, previous?.totalCalls, {
        mode: "percent",
        direction: "neutral",
      }),
    },
    {
      label: "失败次数",
      value: formatCount(summary.failedCalls),
      description: "含超时/错误",
      previous: previous ? formatCount(previous.failedCalls) : undefined,
      delta: buildMetricDelta(summary.failedCalls, previous?.failedCalls, {
        mode: "percent",
        direction: "up-bad",
      }),
    },
    {
      label: "成功率",
      value: formatPercent(summary.successRate),
      description: "成功调用占比",
      previous: previous ? formatPercent(previous.successRate) : undefined,
      delta: buildMetricDelta(summary.successRate, previous?.successRate, {
        mode: "points",
        direction: "up-good",
      }),
    },
  ];
}

export function AdvisorAnalyticsSummary({
  canOpenAdvisor,
  canReadReport,
  refreshKey = 0,
  extraCard,
}: {
  canOpenAdvisor: boolean;
  canReadReport: boolean;
  refreshKey?: number;
  /** 与三张分析卡并列的附加摘要卡（例如分布与趋势） */
  extraCard?: ReactNode;
}) {
  const takeLatest = useLatestRequest();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const toast = useToast();
  const [payload, setPayload] = useState<AdvisorAnalyticsPayload | null>(null);
  const [periodDays, setPeriodDays] = useState<AdvisorAnalyticsPeriod>(() => {
    const fromUrl = parseAdvisorAnalyticsPeriod(searchParams.get("days"));
    return fromUrl ?? 30;
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [staleWarning, setStaleWarning] = useState("");
  const hasDataRef = useRef(false);

  const fetchAnalytics = useCallback(() => {
    const isLatest = takeLatest();
    if (hasDataRef.current) setRefreshing(true);
    else setLoading(true);
    requestAnalytics(periodDays)
      .then((data) => {
        if (!isLatest()) return;
        if (data.analytics) {
          hasDataRef.current = true;
          setPayload(data);
          setStaleWarning("");
        } else if (hasDataRef.current) {
          setStaleWarning(
            data.reason ? ADVISOR_DEGRADED_MESSAGES[data.reason] : "测肤子站暂不可用"
          );
        } else {
          setPayload(data);
        }
        setError("");
      })
      .catch((err) => {
        if (!isLatest()) return;
        setError(
          err instanceof Error
            ? err.message
            : hasDataRef.current
              ? "刷新失败，请稍后重试"
              : "加载分析摘要失败，请稍后重试"
        );
      })
      .finally(() => {
        if (isLatest()) {
          setLoading(false);
          setRefreshing(false);
        }
      });
  }, [periodDays, takeLatest]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics, refreshKey]);

  // 浏览器前进/后退时 URL 会变化，但组件 state 不会自动重置；这里做一个轻量同步。
  useEffect(() => {
    const syncFromUrl = () => {
      const next = parseAdvisorAnalyticsPeriod(
        new URLSearchParams(window.location.search).get("days")
      );
      if (next) setPeriodDays(next);
    };
    window.addEventListener("popstate", syncFromUrl);
    return () => window.removeEventListener("popstate", syncFromUrl);
  }, []);

  const reload = useCallback(() => {
    setError("");
    setStaleWarning("");
    fetchAnalytics();
  }, [fetchAnalytics]);

  const analytics = payload?.analytics ?? null;
  const effectivePeriod = analytics?.periodDays ?? analytics?.funnel?.days ?? periodDays;
  const degradedMessage = payload?.degraded
    ? payload.reason
      ? ADVISOR_DEGRADED_MESSAGES[payload.reason]
      : "测肤子站暂不可用"
    : "";
  const failureMessage = error || staleWarning;
  const fallbackThreshold = analytics?.thresholds?.fallbackRatePercent ?? 10;
  const successThreshold = analytics?.thresholds?.aiSuccessRatePercent ?? 95;
  const qualityWarning =
    analytics?.reportQuality && analytics.reportQuality.fallbackRate > fallbackThreshold
      ? "兜底偏高"
      : undefined;
  const costWarning =
    analytics?.aiCosts && analytics.aiCosts.successRate < successThreshold
      ? "成功率偏低"
      : undefined;
  const recentFallbacks = canReadReport ? (analytics?.reportQuality?.recentFallbacks ?? []) : [];

  const handlePeriodChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const next = parseAdvisorAnalyticsPeriod(event.target.value);
    if (!next) return;
    setPeriodDays(next);
    setError("");
    setStaleWarning("");
    const params = new URLSearchParams(searchParams.toString());
    params.set("days", String(next));
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  const handleExport = () => {
    if (!analytics) return;
    try {
      downloadTextFile(
        buildAdvisorAnalyticsCsvFilename(effectivePeriod),
        buildAdvisorAnalyticsCsv(analytics, analytics.thresholds)
      );
      toast.success("分析摘要 CSV 已导出");
    } catch {
      toast.error("导出失败，请稍后重试");
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        title="数据分析摘要"
        size="md"
        description={
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>统计口径以测肤子站为准；环比仅展示 ±1% 及以上的显著变化。</span>
            {(analytics?.generatedAt || refreshing) && (
              <time
                dateTime={analytics?.generatedAt}
                title={
                  analytics?.generatedAt
                    ? `更新 ${formatMonthDayTime(analytics.generatedAt)}`
                    : undefined
                }
                className="text-xs text-ink-muted"
              >
                ·{" "}
                {analytics?.generatedAt
                  ? `更新 ${formatRelativeTime(analytics.generatedAt)}`
                  : "更新中"}
                {refreshing ? " · 刷新中…" : ""}
              </time>
            )}
          </span>
        }
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="w-28">
              <Select
                aria-label="选择统计周期"
                size="sm"
                options={ADVISOR_ANALYTICS_PERIODS.map((days) => ({
                  value: String(days),
                  label: advisorAnalyticsPeriodLabel(days),
                }))}
                value={String(periodDays)}
                onChange={handlePeriodChange}
              />
            </div>
            {recentFallbacks.length > 0 && (
              <details className="group relative">
                <summary className="flex cursor-pointer list-none items-center gap-1 rounded-control px-2 py-1 text-xs font-medium text-brand-primary transition-colors hover:bg-brand-primary/5 [&::-webkit-details-marker]:hidden">
                  最近兜底 {recentFallbacks.length} 条
                  <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                </summary>
                <div className="absolute right-0 top-full z-dropdown mt-1 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-surface border border-line bg-surface p-2 shadow-popover">
                  <ul className="divide-y divide-line-subtle">
                    {recentFallbacks.map((item) => (
                      <li
                        key={item.sessionId}
                        className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                      >
                        <div className="min-w-0">
                          <p className="text-xs text-ink">{formatMonthDayTime(item.createdAt)}</p>
                          <p
                            className="mt-0.5 truncate text-xs text-ink-muted"
                            title={item.fallbackReason ?? ""}
                          >
                            {item.fallbackReason || "规则兜底"}
                          </p>
                        </div>
                        {item.userId ? (
                          <Link
                            href={`/admin/subsites/advisor/reports/${encodeURIComponent(
                              item.sessionId
                            )}?userId=${encodeURIComponent(item.userId)}`}
                            className="shrink-0 text-xs font-medium text-brand-primary hover:underline"
                          >
                            查看报告
                          </Link>
                        ) : (
                          <span className="shrink-0 text-xs text-ink-muted">缺少用户信息</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={reload}
              loading={loading || refreshing}
              leftIcon={<RefreshCw className="h-4 w-4" />}
              aria-label="刷新数据分析摘要"
            >
              刷新
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={handleExport}
              disabled={!analytics || loading || refreshing}
              leftIcon={<Download className="h-4 w-4" />}
              aria-label="导出分析摘要 CSV"
            >
              导出
            </Button>
          </div>
        }
      />
      {analytics && !refreshing && effectivePeriod !== periodDays && (
        <Alert tone="warning" density="sm" icon={null} role="status">
          子站尚未支持所选周期，当前展示近 {effectivePeriod} 天数据。
        </Alert>
      )}
      {loading && !analytics ? (
        <SummarySkeleton count={extraCard ? 4 : 3} />
      ) : !analytics ? (
        <>
          <Alert
            tone="warning"
            density="md"
            icon={null}
            role="status"
            bodyClassName="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning-fg" />
              <div>
                <p className="text-sm font-medium text-ink">分析摘要暂不可用</p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {failureMessage || degradedMessage || "测肤子站暂未返回数据"}
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={reload}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              重试
            </Button>
          </Alert>
          {extraCard && <div className="grid items-stretch gap-3 lg:grid-cols-4">{extraCard}</div>}
        </>
      ) : (
        <>
          {failureMessage && (
            <Alert
              tone="warning"
              density="sm"
              icon={null}
              role="status"
              bodyClassName="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning-fg" />
                <div>
                  <p className="text-xs font-medium text-ink">分析摘要刷新失败，展示上次数据</p>
                  <p className="mt-0.5 text-xs text-ink-muted">{failureMessage}</p>
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={reload}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                重试
              </Button>
            </Alert>
          )}
          <div
            className={cn(
              "grid items-stretch gap-3",
              extraCard ? "lg:grid-cols-4" : "lg:grid-cols-3"
            )}
          >
            <SummaryCard
              title="转化漏斗"
              summary={
                analytics.funnel
                  ? `近 ${analytics.funnel.days ?? effectivePeriod} 天 · ${formatCount(
                      analytics.funnel.totalSessions
                    )} 次会话 · 完成率 ${formatPercent(analytics.funnel.reportCompletionRate)}`
                  : `近 ${effectivePeriod} 天 · 数据暂不可用`
              }
              icon={<Filter className="h-4 w-4" />}
              metrics={
                analytics.funnel
                  ? buildFunnelMetrics(analytics.funnel)
                  : [
                      { label: "总会话", value: "—" },
                      { label: "完成报告", value: "—" },
                      { label: "查看报告", value: "—" },
                      { label: "报告完成率", value: "—" },
                    ]
              }
              href={`/admin/funnel?days=${analytics.funnel?.days ?? effectivePeriod}`}
              canOpenAdvisor={canOpenAdvisor}
              unavailable={!analytics.funnel}
              compareDays={analytics.funnel?.days ?? effectivePeriod}
              updatedAt={analytics.generatedAt}
              onRetry={reload}
            />
            <SummaryCard
              title="报告质量"
              summary={
                analytics.reportQuality
                  ? `近 ${analytics.reportQuality.days ?? effectivePeriod} 天 · ${formatCount(
                      analytics.reportQuality.totalReports
                    )} 份报告 · 兜底 ${formatPercent(analytics.reportQuality.fallbackRate)}`
                  : `近 ${effectivePeriod} 天 · 数据暂不可用`
              }
              icon={<Activity className="h-4 w-4" />}
              metrics={
                analytics.reportQuality
                  ? buildReportQualityMetrics(analytics.reportQuality)
                  : [
                      { label: "报告总数", value: "—" },
                      { label: "AI 文案", value: "—" },
                      { label: "规则兜底", value: "—" },
                      { label: "平均耗时", value: "—" },
                    ]
              }
              href={`/admin/report-quality?days=${analytics.reportQuality?.days ?? effectivePeriod}`}
              canOpenAdvisor={canOpenAdvisor}
              unavailable={!analytics.reportQuality}
              warning={qualityWarning}
              compareDays={analytics.reportQuality?.days ?? effectivePeriod}
              updatedAt={analytics.generatedAt}
              onRetry={reload}
            />
            <SummaryCard
              title="AI 成本"
              summary={
                analytics.aiCosts
                  ? `近 ${analytics.aiCosts.days ?? effectivePeriod} 天 · ${formatMoney(
                      analytics.aiCosts.totalCost
                    )} · 成功率 ${formatPercent(analytics.aiCosts.successRate)}`
                  : `近 ${effectivePeriod} 天 · 数据暂不可用`
              }
              icon={<BarChart3 className="h-4 w-4" />}
              metrics={
                analytics.aiCosts
                  ? buildAICostMetrics(analytics.aiCosts)
                  : [
                      { label: "总费用", value: "—" },
                      { label: "调用次数", value: "—" },
                      { label: "失败次数", value: "—" },
                      { label: "成功率", value: "—" },
                    ]
              }
              href={`/admin/ai-costs?period=${advisorAnalyticsPeriodToCostQuery(periodDays)}`}
              canOpenAdvisor={canOpenAdvisor}
              unavailable={!analytics.aiCosts}
              warning={costWarning}
              compareDays={analytics.aiCosts?.days ?? effectivePeriod}
              updatedAt={analytics.generatedAt}
              onRetry={reload}
            />
            {extraCard}
          </div>
        </>
      )}
    </section>
  );
}
