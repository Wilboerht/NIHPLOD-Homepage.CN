"use client";
import { Skeleton } from "@/components/ui/Skeleton";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ExternalLink, Lock, RefreshCw } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatMonthDayTime } from "@/lib/format";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";
import { ADVISOR_DEGRADED_MESSAGES } from "@/lib/advisor-degraded";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { deferInEffect } from "@/hooks/deferInEffect";
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { StatStrip } from "@/components/admin/StatStrip";
import { AdvisorAnalyticsSummary } from "@/components/admin/advisor/AdvisorAnalyticsSummary";
import {
  SkinTypeDonutChart,
  WEEKLY_COMPLETED_COLOR,
  WEEKLY_STARTED_COLOR,
  WeeklyGrowthChart,
} from "@/components/admin/advisor/AdvisorSubsiteCharts";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import type {
  AdvisorAIHealth,
  AdvisorDashboardPayload,
  AdvisorSubsiteDashboard,
} from "@/types/advisor-dashboard";
import { PageStack } from "@/components/admin";

const QUICK_LINKS = [
  { label: "子站仪表盘", path: "/admin", description: "测肤子站数据总览" },
  { label: "转化漏斗", path: "/admin/funnel", description: "近 30 天 8 步转化漏斗" },
  { label: "报告质量", path: "/admin/report-quality", description: "AI 文案与规则兜底质量" },
  { label: "测肤用户", path: "/admin/users", description: "子站用户列表与配额" },
  { label: "推荐规则", path: "/admin/recommendation-rules", description: "AI 推荐条件与优先级" },
  { label: "AI 成本", path: "/admin/ai-costs", description: "Token 成本与失败记录" },
  { label: "测肤产品", path: "/admin/products", description: "推荐产品与肤质标签" },
  { label: "数据导出", path: "/admin/exports", description: "产品/白皮书/用户/会话/审计 CSV" },
  { label: "安全审计", path: "/admin/audit-logs", description: "子站管理员操作记录" },
] as const;

function requestDashboard(): Promise<AdvisorDashboardPayload> {
  return apiGet<AdvisorDashboardPayload>("/api/admin/subsites/advisor/overview");
}

function healthBadge(health: AdvisorAIHealth | null | undefined) {
  if (!health) return { label: "未知", variant: "secondary" as const };
  if (health.status === "critical") return { label: "异常", variant: "danger" as const };
  if (health.status === "warning") return { label: "注意", variant: "warning" as const };
  return { label: "正常", variant: "success" as const };
}

function PageSkeleton() {
  return (
    <>
      <PanelCard padding="sm">
        <div className="grid gap-4 xl:grid-cols-12">
          <div className="xl:col-span-7">
            <Skeleton className="mb-2 h-3 w-16 rounded bg-surface-hover" />
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="space-y-2">
                  <Skeleton className="h-3 w-14 rounded bg-surface-hover" />
                  <Skeleton className="h-6 w-20 rounded bg-surface-hover" />
                </div>
              ))}
            </div>
          </div>
          <div className="border-t border-line pt-3 xl:col-span-5 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0">
            <Skeleton className="mb-3 h-3 w-14 rounded bg-surface-hover" />
            <div className="space-y-3">
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton key={index} className="h-5 rounded bg-surface-muted" />
              ))}
            </div>
          </div>
        </div>
        <div className="mt-3 border-t border-line pt-3">
          <Skeleton className="h-5 w-full rounded bg-surface-muted" />
        </div>
      </PanelCard>
      <PanelCard padding="sm">
        <div className="grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, index) => (
            <div key={index} className="space-y-3">
              <Skeleton className="h-3 w-20 rounded bg-surface-hover" />
              <Skeleton className="h-24 rounded-control bg-surface-muted" />
            </div>
          ))}
        </div>
      </PanelCard>
    </>
  );
}

function QuickLinks({ canOpenAdvisor }: { canOpenAdvisor: boolean }) {
  if (!canOpenAdvisor) {
    return (
      <p className="text-xs text-ink-muted">
        需要测肤子站访问权限（advisor:access）才能打开子站后台，请联系超级管理员授权。
      </p>
    );
  }

  return (
    <div className="flex flex-wrap gap-1.5">
      {QUICK_LINKS.map((link) => (
        <a
          key={link.path}
          href={buildAdvisorAdminLink(link.path)}
          target="_blank"
          rel="noopener noreferrer"
          title={link.description}
          aria-label={`${link.label}（${link.description}，新标签页打开）`}
          className="group inline-flex items-center gap-1.5 rounded-control border border-line px-2.5 py-1.5 text-sm font-medium text-ink-secondary transition-colors hover:border-brand-primary/30 hover:bg-brand-primary/5 hover:text-brand-primary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
        >
          {link.label}
          <ExternalLink
            className="h-3 w-3 text-ink-faint group-hover:text-brand-primary"
            aria-hidden="true"
          />
        </a>
      ))}
    </div>
  );
}

function BudgetBar({
  label,
  usage,
  budget,
  percent,
}: {
  label: string;
  usage: number;
  budget: number;
  percent: number;
}) {
  const configured = budget > 0;
  const width = configured ? Math.min(Math.max(percent, 0), 100) : 0;
  const percentLabel = `${Math.round(percent * 10) / 10}%`;
  const color =
    percent >= 100
      ? "bg-status-danger-fg"
      : percent >= 80
        ? "bg-status-warning-fg"
        : "bg-status-success-fg";

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-ink-muted">{label}</span>
        <span className="font-mono tabular-nums text-ink/80">
          ¥{usage.toFixed(2)}
          {configured ? ` / ¥${budget.toFixed(2)} · ${percentLabel}` : " · 未配置"}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-hover">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function AIHealthSummary({
  health,
  canOpenAdvisor,
}: {
  health: AdvisorAIHealth | null;
  canOpenAdvisor: boolean;
}) {
  if (!health) {
    return (
      <div>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink">AI 健康</h2>
          <Badge variant="secondary" size="sm">
            未知
          </Badge>
        </div>
        <p className="mt-2 text-xs text-ink-muted">AI 健康数据暂不可用。</p>
      </div>
    );
  }

  const badge = healthBadge(health);
  const activeCircuits = health.circuits.filter(
    (item) => item.failureCount > 0 || item.state !== "closed"
  );

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-ink">AI 健康</h2>
        <div className="flex items-center gap-2">
          {canOpenAdvisor && (
            <a
              href={buildAdvisorAdminLink("/admin/ai-costs")}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
            >
              AI 成本
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
          <Badge variant={badge.variant} size="sm">
            {badge.label}
          </Badge>
        </div>
      </div>
      <div className="mt-2 space-y-2">
        <BudgetBar
          label="今日预算"
          usage={health.usage.dailyCost}
          budget={health.budget.dailyCost}
          percent={health.dailyUsagePercent}
        />
        <BudgetBar
          label="本月预算"
          usage={health.usage.monthlyCost}
          budget={health.budget.monthlyCost}
          percent={health.monthlyUsagePercent}
        />
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-ink-muted">熔断器</span>
          {activeCircuits.length === 0 ? (
            <span className="text-status-success-strong">全部正常</span>
          ) : (
            <span className="text-status-warning-strong">{activeCircuits.length} 个异常</span>
          )}
        </div>
        {activeCircuits.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {activeCircuits.map((circuit) => {
              const blocked = circuit.isBlocked || circuit.state === "open";
              return (
                <Badge key={circuit.service} variant={blocked ? "danger" : "warning"}>
                  {circuit.service}
                  {blocked
                    ? " 已熔断"
                    : circuit.failureCount > 0
                      ? ` 失败 ${circuit.failureCount} 次`
                      : " 半开"}
                </Badge>
              );
            })}
          </div>
        )}
        {health.exhausted && (
          <p className="text-xs text-status-danger-fg">
            预算已耗尽{health.exhaustedReason ? `：${health.exhaustedReason}` : ""}
          </p>
        )}
      </div>
    </div>
  );
}

function DashboardContent({
  dashboard,
  canOpenAdvisor,
}: {
  dashboard: AdvisorSubsiteDashboard;
  canOpenAdvisor: boolean;
}) {
  const { overview, health } = dashboard;
  const skinTotal = dashboard.skinTypeDistribution.reduce((sum, item) => sum + item.value, 0);

  return (
    <>
      <PanelCard padding="sm">
        <div className="grid gap-4 xl:grid-cols-12">
          <div className="xl:col-span-7">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">运行概览</h2>
              <span className="text-xs text-ink-faint">
                产品库 {overview.totalProducts.toLocaleString("zh-CN")} · 每分钟自动刷新
              </span>
            </div>
            <StatStrip
              items={[
                {
                  label: "测肤用户",
                  value: overview.totalUsers.toLocaleString("zh-CN"),
                  description: "累计注册",
                },
                {
                  label: "累计测肤",
                  value: overview.totalSessions.toLocaleString("zh-CN"),
                  description: `已完成 ${overview.completedSessions.toLocaleString("zh-CN")}`,
                },
                {
                  label: "今日测肤",
                  value: overview.todaySessions.toLocaleString("zh-CN"),
                  description: `今日完成 ${overview.todayCompletions.toLocaleString("zh-CN")}`,
                },
                {
                  label: "完成率",
                  value: `${overview.completionRate}%`,
                  description: "累计完成占比",
                },
              ]}
            />
          </div>
          <div className="border-t border-line pt-3 xl:col-span-5 xl:border-l xl:border-t-0 xl:pl-4 xl:pt-0">
            <AIHealthSummary health={health} canOpenAdvisor={canOpenAdvisor} />
          </div>
        </div>

        <div className="mt-3 border-t border-line pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-ink">子站后台</h2>
            {canOpenAdvisor && <span className="text-xs text-ink-faint">新标签页打开</span>}
          </div>
          <QuickLinks canOpenAdvisor={canOpenAdvisor} />
        </div>
      </PanelCard>

      <PanelCard padding="sm">
        <div className="grid gap-4 lg:grid-cols-2">
          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">肤质分布</h2>
              <span className="text-xs text-ink-faint">共 {skinTotal} 条</span>
            </div>
            <SkinTypeDonutChart items={dashboard.skinTypeDistribution} total={skinTotal} />
          </section>
          <section className="border-t border-line pt-3 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">近 7 日趋势</h2>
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
      </PanelCard>
    </>
  );
}

function NoticePanel({
  icon,
  title,
  description,
  action,
  canOpenAdvisor,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  canOpenAdvisor: boolean;
}) {
  return (
    <PanelCard padding="sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 shrink-0">{icon}</span>
          <div>
            <p className="text-sm font-medium text-ink">{title}</p>
            <p className="mt-0.5 text-xs text-ink-muted">{description}</p>
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="mt-3 border-t border-line pt-3">
        <h2 className="mb-2 text-sm font-medium text-ink">子站后台</h2>
        <QuickLinks canOpenAdvisor={canOpenAdvisor} />
      </div>
    </PanelCard>
  );
}

function PageFrame({
  children,
  canReadStats,
  refreshing,
  updatedAt,
  onRefresh,
}: {
  children: ReactNode;
  canReadStats: boolean;
  refreshing: boolean;
  updatedAt?: string;
  onRefresh?: () => void;
}) {
  return (
    <PageStack className="gap-4">
      <PageHeader
        title="测肤子站"
        description="smart.nihplod.cn 的运行概览、分析摘要与后台入口"
        actions={
          canReadStats && onRefresh ? (
            <div className="flex items-center gap-2">
              {updatedAt && (
                <span className="hidden text-xs text-ink-faint md:inline">
                  更新 {formatMonthDayTime(updatedAt)}
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={onRefresh}
                loading={refreshing}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                刷新
              </Button>
            </div>
          ) : undefined
        }
      />
      {children}
    </PageStack>
  );
}

export default function AdvisorSubsitePage() {
  const { can, loading: sessionLoading } = useAdminPermissions();
  const toast = useToast();
  const takeLatest = useLatestRequest();
  const payloadRef = useRef<AdvisorDashboardPayload | null>(null);
  const pollInFlightRef = useRef(false);
  const [payload, setPayload] = useState<AdvisorDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);

  const canReadStats = can("advisor:stats:read");
  const canOpenAdvisor = can("advisor:access") || can("advisor:admin");

  const load = useCallback(
    async (mode: "initial" | "refresh" | "poll") => {
      const isLatest = takeLatest();
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      try {
        const data = await requestDashboard();
        if (!isLatest()) return;
        payloadRef.current = data;
        setPayload(data);
        setError("");
      } catch (err) {
        if (!isLatest()) return;
        const message = err instanceof ApiError ? err.message : "加载测肤子站概览失败，请稍后重试";
        if (payloadRef.current) {
          // 已有数据时刷新失败：保留上次快照，仅手动刷新提示
          if (mode === "refresh") toast.error("刷新失败，展示上次数据");
          return;
        }
        setPayload(null);
        setError(message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [takeLatest, toast]
  );

  useEffect(() => {
    if (sessionLoading || !canReadStats) return;
    deferInEffect(() => load("initial"));
  }, [canReadStats, sessionLoading, load]);

  // 概览是快照数据：页面可见时每分钟静默刷新一次，失败不打扰用户
  useEffect(() => {
    if (sessionLoading || !canReadStats) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      void load("poll").finally(() => {
        pollInFlightRef.current = false;
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [canReadStats, sessionLoading, load]);

  const reload = useCallback(() => {
    setSummaryRefreshKey((key) => key + 1);
    void load("refresh");
  }, [load]);

  if (sessionLoading) {
    return (
      <PageFrame canReadStats={false} refreshing={false}>
        <PageSkeleton />
      </PageFrame>
    );
  }

  if (!canReadStats) {
    return (
      <PageFrame canReadStats={false} refreshing={false}>
        <NoticePanel
          icon={<Lock className="h-4 w-4 text-ink-faint" />}
          title="无权查看测肤子站概览"
          description="需要测肤子站概览权限（advisor:stats:read），请联系超级管理员授权。"
          canOpenAdvisor={canOpenAdvisor}
        />
      </PageFrame>
    );
  }

  if (loading) {
    return (
      <PageFrame canReadStats refreshing={false}>
        <PageSkeleton />
      </PageFrame>
    );
  }

  if (error) {
    return (
      <PageFrame canReadStats refreshing={refreshing} onRefresh={reload}>
        <NoticePanel
          icon={<AlertTriangle className="h-4 w-4 text-status-warning-fg" />}
          title="加载测肤子站概览失败"
          description={error}
          action={
            <Button size="sm" variant="outline" loading={refreshing} onClick={reload}>
              重试
            </Button>
          }
          canOpenAdvisor={canOpenAdvisor}
        />
      </PageFrame>
    );
  }

  if (!payload || payload.degraded || !payload.dashboard) {
    return (
      <PageFrame canReadStats refreshing={refreshing} onRefresh={reload}>
        <NoticePanel
          icon={<AlertTriangle className="h-4 w-4 text-status-warning-fg" />}
          title="测肤子站暂不可用"
          description={payload?.reason ? ADVISOR_DEGRADED_MESSAGES[payload.reason] : "请稍后重试"}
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
          canOpenAdvisor={canOpenAdvisor}
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame
      canReadStats
      refreshing={refreshing}
      updatedAt={payload.dashboard.generatedAt}
      onRefresh={reload}
    >
      <DashboardContent dashboard={payload.dashboard} canOpenAdvisor={canOpenAdvisor} />
      <AdvisorAnalyticsSummary canOpenAdvisor={canOpenAdvisor} refreshKey={summaryRefreshKey} />
    </PageFrame>
  );
}
