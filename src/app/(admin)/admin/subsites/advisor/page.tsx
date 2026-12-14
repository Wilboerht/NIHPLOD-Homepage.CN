"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, FileText, Lock, RefreshCw } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatMonthDayTime, formatRelativeTime } from "@/lib/format";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";
import { ADVISOR_DEGRADED_MESSAGES } from "@/lib/advisor-degraded";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAutoRefreshPreference } from "@/hooks/useAutoRefreshPreference";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { deferInEffect } from "@/hooks/deferInEffect";
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { StatStrip } from "@/components/admin/StatStrip";
import { AdvisorAnalyticsSummary } from "@/components/admin/advisor/AdvisorAnalyticsSummary";
import { AdvisorAutoRefresh } from "@/components/admin/advisor/AdvisorAutoRefresh";
import { AdvisorHealthStrip } from "@/components/admin/advisor/AdvisorHealthCard";
import { AdvisorEntrances } from "@/components/admin/advisor/AdvisorEntrances";
import {
  advisorSkinTypeLabel,
  SkinTypeDonutChart,
  WEEKLY_COMPLETED_COLOR,
  WEEKLY_STARTED_COLOR,
  WeeklyGrowthChart,
} from "@/components/admin/advisor/AdvisorSubsiteCharts";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import type { AdvisorDashboardPayload, AdvisorSubsiteDashboard } from "@/types/advisor-dashboard";
import { Alert, ErrorState, PageStack, SummaryModalCard } from "@/components/admin";

function requestDashboard(): Promise<AdvisorDashboardPayload> {
  return apiGet<AdvisorDashboardPayload>("/api/admin/subsites/advisor/overview");
}

function PageSkeleton() {
  return (
    <>
      <PanelCard padding="sm">
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-2">
            <Skeleton className="h-4 w-24 bg-surface-hover" />
            <Skeleton className="h-3 w-40 bg-surface-muted" />
          </div>
          <Skeleton className="h-6 w-20 bg-surface-hover" />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-3 w-14 bg-surface-hover" />
              <Skeleton className="h-6 w-20 bg-surface-hover" />
              <Skeleton className="h-3 w-16 bg-surface-muted" />
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3 border-t border-line pt-3">
          <Skeleton className="h-4 w-16 bg-surface-hover" />
          <Skeleton className="h-4 w-56 bg-surface-muted" />
        </div>
      </PanelCard>
    </>
  );
}

function DistributionTrendCard({
  dashboard,
  canOpenAdvisor,
}: {
  dashboard: AdvisorSubsiteDashboard;
  canOpenAdvisor: boolean;
}) {
  const skinTotal = dashboard.skinTypeDistribution.reduce((sum, item) => sum + item.value, 0);
  const topSkin = [...dashboard.skinTypeDistribution]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)[0];
  const topSkinLabel = topSkin ? advisorSkinTypeLabel(topSkin.key, topSkin.name) : "—";
  const chartSummary =
    skinTotal > 0
      ? `肤质以 ${topSkinLabel} 为主（共 ${skinTotal.toLocaleString("zh-CN")} 条）· 近 7 日趋势`
      : "暂无肤质分布数据";
  const weeklyStarted = dashboard.weeklyGrowth.reduce((sum, item) => sum + item.started, 0);
  const weeklyCompleted = dashboard.weeklyGrowth.reduce((sum, item) => sum + item.completed, 0);
  const weeklyCompletionRate =
    weeklyStarted > 0 ? Math.round((weeklyCompleted / weeklyStarted) * 100) : 0;

  return (
    <SummaryModalCard
      title="分布与趋势"
      summary={chartSummary}
      modalTitle="分布与趋势"
      modalDescription="肤质分布与近 7 日测肤趋势。"
      modalSize="xl"
      className="flex h-full flex-col"
    >
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
          <div className="min-w-0 space-y-1 bg-surface p-3">
            <dt className="text-xs text-ink-muted">肤质样本</dt>
            <dd className="text-sm font-semibold tabular-nums text-ink">
              {skinTotal.toLocaleString("zh-CN")} 条
            </dd>
          </div>
          <div className="min-w-0 space-y-1 bg-surface p-3">
            <dt className="text-xs text-ink-muted">7 日开始</dt>
            <dd className="text-sm font-semibold tabular-nums text-ink">
              {weeklyStarted.toLocaleString("zh-CN")}
            </dd>
          </div>
          <div className="min-w-0 space-y-1 bg-surface p-3">
            <dt className="text-xs text-ink-muted">7 日完成</dt>
            <dd className="text-sm font-semibold tabular-nums text-ink">
              {weeklyCompleted.toLocaleString("zh-CN")}
            </dd>
          </div>
          <div className="min-w-0 space-y-1 bg-surface p-3">
            <dt className="text-xs text-ink-muted">完成率</dt>
            <dd className="text-sm font-semibold tabular-nums text-ink">{weeklyCompletionRate}%</dd>
          </div>
        </dl>
        <div className="grid gap-5 lg:grid-cols-2">
          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">肤质分布</h3>
            </div>
            <SkinTypeDonutChart items={dashboard.skinTypeDistribution} total={skinTotal} />
          </section>
          <section className="border-t border-line pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">近 7 日趋势</h3>
              <span className="flex items-center gap-3 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: WEEKLY_STARTED_COLOR }}
                    aria-hidden="true"
                  />
                  开始
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: WEEKLY_COMPLETED_COLOR }}
                    aria-hidden="true"
                  />
                  完成
                </span>
              </span>
            </div>
            <WeeklyGrowthChart items={dashboard.weeklyGrowth} />
          </section>
        </div>
        {canOpenAdvisor && (
          <div className="flex justify-end border-t border-line pt-3">
            <a
              href={buildAdvisorAdminLink("/admin")}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
            >
              查看完整数据
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </SummaryModalCard>
  );
}

function OverviewSection({
  dashboard,
  autoRefreshControl,
  canOpenAdvisor,
  lastSuccessAt,
  lastFailureAt,
}: {
  dashboard: AdvisorSubsiteDashboard;
  autoRefreshControl?: ReactNode;
  canOpenAdvisor: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}) {
  const { overview, health } = dashboard;
  const testedUsers = overview.testedUsers ?? overview.totalUsers;
  const productSyncAge =
    overview.productSyncedAt && dashboard.generatedAt
      ? new Date(dashboard.generatedAt).getTime() - new Date(overview.productSyncedAt).getTime()
      : null;
  const productSyncStale = productSyncAge != null && productSyncAge > 24 * 60 * 60 * 1000;
  const productSyncLabel = overview.productSyncedAt
    ? formatRelativeTime(overview.productSyncedAt)
    : null;
  const productSyncDays =
    productSyncAge == null ? 0 : Math.max(1, Math.floor(productSyncAge / 86_400_000));
  const productDescription: ReactNode = productSyncStale ? (
    <>
      {overview.aiProducts == null ? null : `AI 可用 ${overview.aiProducts} · `}
      <span className="font-medium text-status-warning-strong">同步延迟 {productSyncDays} 天</span>
    </>
  ) : overview.aiProducts == null ? (
    productSyncLabel ? (
      `同步 ${productSyncLabel}`
    ) : (
      "已同步产品"
    )
  ) : (
    `AI 可用 ${overview.aiProducts}${productSyncLabel ? ` · ${productSyncLabel}` : ""}`
  );
  const advisorHref = (path: string) => (canOpenAdvisor ? buildAdvisorAdminLink(path) : undefined);

  return (
    <PanelCard padding="sm" title="运行概览" headerClassName="mb-3" action={autoRefreshControl}>
      <StatStrip
        items={[
          {
            label: overview.testedUsers == null ? "注册用户" : "测肤用户",
            value: testedUsers.toLocaleString("zh-CN"),
            description: `累计注册 ${overview.totalUsers.toLocaleString("zh-CN")}`,
            href: advisorHref("/admin/users"),
            newTab: canOpenAdvisor,
          },
          {
            label: "累计测肤",
            value: overview.totalSessions.toLocaleString("zh-CN"),
            description: `已完成 ${overview.completedSessions.toLocaleString("zh-CN")}`,
            href: advisorHref("/admin/funnel"),
            newTab: canOpenAdvisor,
          },
          {
            label: "今日测肤",
            value: overview.todaySessions.toLocaleString("zh-CN"),
            description: `今日完成 ${overview.todayCompletions.toLocaleString("zh-CN")}`,
            href: advisorHref("/admin/funnel"),
            newTab: canOpenAdvisor,
          },
          {
            label: "完成率",
            value: `${overview.completionRate}%`,
            description: "累计完成占比",
            href: advisorHref("/admin/funnel"),
            newTab: canOpenAdvisor,
          },
          {
            label: "产品库",
            value: overview.totalProducts.toLocaleString("zh-CN"),
            description: productDescription,
            href: advisorHref("/admin/products"),
            newTab: canOpenAdvisor,
          },
        ]}
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line pt-3">
        <div className="min-w-0 flex-1">
          <AdvisorHealthStrip health={health} />
        </div>
        <span
          className="shrink-0 text-xs text-ink-muted"
          title={[lastSuccessAt, lastFailureAt]
            .filter((value): value is string => Boolean(value))
            .map((value) => formatMonthDayTime(value))
            .join(" / ")}
        >
          {lastSuccessAt ? `更新 ${formatRelativeTime(lastSuccessAt)}` : "尚未更新"}
          {lastFailureAt ? ` · 失败 ${formatRelativeTime(lastFailureAt)}` : ""}
        </span>
      </div>
    </PanelCard>
  );
}

function PageFrame({
  children,
  canReadStats,
  canReadReports,
  canOpenAdvisor,
  refreshing,
  onRefresh,
}: {
  children: ReactNode;
  canReadStats: boolean;
  canReadReports: boolean;
  canOpenAdvisor: boolean;
  refreshing: boolean;
  onRefresh?: () => void;
}) {
  return (
    <PageStack className="gap-4">
      <PageHeader
        title="测肤子站概览"
        description="smart.nihplod.cn 的运行概览、分析摘要与后台入口"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canReadStats && onRefresh && (
              <Button
                variant="outline"
                size="sm"
                onClick={onRefresh}
                loading={refreshing}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                刷新全部
              </Button>
            )}
            {canReadReports && (
              <Button
                asChild
                variant="outline"
                size="sm"
                leftIcon={<FileText className="h-4 w-4" />}
              >
                <Link href="/admin/subsites/advisor/reports">报告查询</Link>
              </Button>
            )}
            {canOpenAdvisor && (
              <Button asChild size="sm">
                <a href={buildAdvisorAdminLink("/admin")} target="_blank" rel="noopener noreferrer">
                  打开测肤工作台
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </Button>
            )}
          </div>
        }
      />
      {children}
    </PageStack>
  );
}

export default function AdvisorSubsitePage() {
  const { can, loading: sessionLoading } = useAdminPermissions();
  const takeLatest = useLatestRequest();
  const payloadRef = useRef<AdvisorDashboardPayload | null>(null);
  const pollInFlightRef = useRef(false);
  const [payload, setPayload] = useState<AdvisorDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [staleError, setStaleError] = useState("");
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);
  const { enabled: autoRefresh, setEnabled: setAutoRefresh } = useAutoRefreshPreference();
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);
  const [lastFailureAt, setLastFailureAt] = useState<string | null>(null);
  const [nextRefreshAt, setNextRefreshAt] = useState<number | null>(null);
  const [pageVisible, setPageVisible] = useState(true);
  const lastSuccessAtRef = useRef(0);

  const canReadStats = can("advisor:stats:read");
  const canOpenAdvisor = can("advisor:access") || can("advisor:admin");
  const canReadReport = can("users:read") && can("advisor:report:read");

  const load = useCallback(
    async (mode: "initial" | "refresh" | "poll") => {
      const isLatest = takeLatest();
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      try {
        const data = await requestDashboard();
        if (!isLatest()) return;
        if (data.degraded || !data.dashboard) {
          setLastFailureAt(new Date().toISOString());
          if (payloadRef.current?.dashboard) {
            // 已有数据时上游降级：保留上次快照，等待下次刷新恢复
            setStaleError(
              data.reason ? ADVISOR_DEGRADED_MESSAGES[data.reason] : "测肤子站暂不可用"
            );
            return;
          }
          payloadRef.current = data;
          setPayload(data);
          setError("");
          setStaleError("");
          return;
        }
        payloadRef.current = data;
        setPayload(data);
        setError("");
        setStaleError("");
        const successAt = Date.now();
        lastSuccessAtRef.current = successAt;
        setLastSuccessAt(new Date(successAt).toISOString());
        setNextRefreshAt(successAt + 60_000);
      } catch (err) {
        if (!isLatest()) return;
        const message = err instanceof ApiError ? err.message : "加载测肤子站概览失败，请稍后重试";
        setLastFailureAt(new Date().toISOString());
        if (payloadRef.current?.dashboard) {
          // 已有数据时刷新失败：保留上次快照，页面顶部提示
          setStaleError(message);
          return;
        }
        setPayload(null);
        setError(message);
      } finally {
        if (isLatest()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [takeLatest]
  );

  useEffect(() => {
    if (sessionLoading || !canReadStats) return;
    deferInEffect(() => load("initial"));
  }, [canReadStats, sessionLoading, load]);

  // 概览是快照数据：页面可见且自动刷新开启时每分钟静默刷新一次；失败保留上次数据并提示。
  useEffect(() => {
    if (sessionLoading || !canReadStats || !autoRefresh) return;
    const intervalMs = 60_000;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setNextRefreshAt(Date.now() + intervalMs);
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      void load("poll").finally(() => {
        pollInFlightRef.current = false;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoRefresh, canReadStats, sessionLoading, load]);

  // 页面隐藏时暂停倒计时与轮询，恢复可见且数据过期时立即补刷。
  useEffect(() => {
    const onVisibilityChange = () => {
      const visible = document.visibilityState === "visible";
      setPageVisible(visible);
      if (!visible) {
        setNextRefreshAt(null);
        return;
      }
      if (!autoRefresh || sessionLoading || !canReadStats) return;
      setNextRefreshAt(Date.now() + 60_000);
      if (Date.now() - lastSuccessAtRef.current > 60_000 && !pollInFlightRef.current) {
        pollInFlightRef.current = true;
        void load("poll").finally(() => {
          pollInFlightRef.current = false;
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [autoRefresh, canReadStats, load, sessionLoading]);

  const handleAutoRefreshToggle = useCallback(
    (enabled: boolean) => {
      setAutoRefresh(enabled);
      setNextRefreshAt(enabled ? Date.now() + 60_000 : null);
    },
    [setAutoRefresh]
  );

  const reload = useCallback(() => {
    if (autoRefresh) setNextRefreshAt(Date.now() + 60_000);
    setSummaryRefreshKey((key) => key + 1);
    void load("refresh");
  }, [autoRefresh, load]);

  // 分析摘要与概览独立取数：无论概览成功/失败，都并行加载自己的数据。
  const distributionCard = payload?.dashboard ? (
    <DistributionTrendCard dashboard={payload.dashboard} canOpenAdvisor={canOpenAdvisor} />
  ) : null;
  const analytics = canReadStats ? (
    <AdvisorAnalyticsSummary
      canOpenAdvisor={canOpenAdvisor}
      canReadReport={canReadReport}
      refreshKey={summaryRefreshKey}
      extraCard={distributionCard}
    />
  ) : null;

  if (sessionLoading) {
    return (
      <PageFrame
        canReadStats={false}
        canReadReports={false}
        canOpenAdvisor={false}
        refreshing={false}
      >
        <PageSkeleton />
      </PageFrame>
    );
  }

  if (!canReadStats) {
    return (
      <PageFrame
        canReadStats={false}
        canReadReports={canReadReport}
        canOpenAdvisor={canOpenAdvisor}
        refreshing={false}
      >
        <Alert
          tone="neutral"
          title="无权查看测肤子站概览"
          icon={<Lock className="h-4 w-4" aria-hidden="true" />}
        >
          需要测肤子站概览权限（advisor:stats:read），请联系超级管理员授权。
        </Alert>
        <AdvisorEntrances canOpenAdvisor={canOpenAdvisor} />
      </PageFrame>
    );
  }

  if (loading) {
    return (
      <PageFrame
        canReadStats
        canReadReports={canReadReport}
        canOpenAdvisor={canOpenAdvisor}
        refreshing={false}
        onRefresh={reload}
      >
        <PageSkeleton />
        {analytics}
        <AdvisorEntrances canOpenAdvisor={canOpenAdvisor} />
      </PageFrame>
    );
  }

  if (error) {
    return (
      <PageFrame
        canReadStats
        canReadReports={canReadReport}
        canOpenAdvisor={canOpenAdvisor}
        refreshing={refreshing}
        onRefresh={reload}
      >
        <ErrorState
          title="加载测肤子站概览失败"
          description={error}
          action={
            <Button size="sm" variant="outline" loading={refreshing} onClick={reload}>
              重试
            </Button>
          }
        />
        {analytics}
        <AdvisorEntrances canOpenAdvisor={canOpenAdvisor} />
      </PageFrame>
    );
  }

  if (!payload || payload.degraded || !payload.dashboard) {
    return (
      <PageFrame
        canReadStats
        canReadReports={canReadReport}
        canOpenAdvisor={canOpenAdvisor}
        refreshing={refreshing}
        onRefresh={reload}
      >
        <Alert
          tone="warning"
          title="测肤子站暂不可用"
          action={
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={refreshing}
              onClick={reload}
            >
              重新加载
            </Button>
          }
        >
          {payload?.reason ? ADVISOR_DEGRADED_MESSAGES[payload.reason] : "请稍后重试"}
        </Alert>
        {analytics}
        <AdvisorEntrances canOpenAdvisor={canOpenAdvisor} />
      </PageFrame>
    );
  }

  return (
    <PageFrame
      canReadStats
      canReadReports={canReadReport}
      canOpenAdvisor={canOpenAdvisor}
      refreshing={refreshing}
      onRefresh={reload}
    >
      {staleError && (
        <Alert
          tone="warning"
          title="概览刷新失败，展示上次数据"
          action={
            <Button size="sm" variant="outline" loading={refreshing} onClick={reload}>
              重试
            </Button>
          }
        >
          {staleError}（数据更新于 {formatMonthDayTime(payload.dashboard.generatedAt)}）
        </Alert>
      )}
      <OverviewSection
        dashboard={payload.dashboard}
        canOpenAdvisor={canOpenAdvisor}
        lastSuccessAt={lastSuccessAt}
        lastFailureAt={lastFailureAt}
        autoRefreshControl={
          <AdvisorAutoRefresh
            enabled={autoRefresh}
            onToggle={handleAutoRefreshToggle}
            nextRefreshAt={nextRefreshAt}
            pageVisible={pageVisible}
            refreshing={refreshing}
            lastSuccessAt={lastSuccessAt}
            lastFailureAt={lastFailureAt}
            showMeta={false}
          />
        }
      />
      {analytics}
      <AdvisorEntrances canOpenAdvisor={canOpenAdvisor} />
    </PageFrame>
  );
}
