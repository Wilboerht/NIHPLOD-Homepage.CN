"use client";

/**
 * SSO 统计概览页
 * /admin/oauth/stats
 *
 * 单页承载：运行 KPI、近 7 日成功/失败趋势、本月事件分布、
 * Client 维度运行状况与最近失败事件。
 * 仅 sso:read 可访问（API 层强制校验），创建 Client 入口另需 sso:clients:write。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  Boxes,
  CalendarDays,
  CalendarRange,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Skeleton } from "@/components/ui/Skeleton";
import { DistributionCard } from "@/components/admin/charts/DistributionCard";
import { EventTrendChart } from "@/components/admin/charts/EventTrendChart";
import { apiGet } from "@/lib/api-client";
import type { AdminDistribution } from "@/lib/admin-stats-data";
import { formatMonthDayTime } from "@/lib/format";
import { formatSsoEventShort } from "@/lib/sso-events";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import {
  AdminHubTabs,
  Alert,
  ErrorState,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  StatStrip,
  StaticTable,
  type StatStripItem,
} from "@/components/admin";

interface OAuthStatsClient {
  clientId: string;
  clientName: string | null;
  eventsThisMonth: number;
  failedEvents: number;
  authorizeTotal: number;
  authorizeFailed: number;
  successRate: number | null;
  activeSessions: number;
  lastEventAt: string | null;
}

interface OAuthStatsFailureGroup {
  key: string;
  clientId: string | null;
  clientName: string | null;
  event: string;
  count: number;
  lastAt: string | null;
}

interface OAuthStats {
  activeClients: number;
  activeSessions: number;
  activeRefreshTokens: number;
  events: {
    today: number;
    thisWeek: number;
    thisMonth: number;
  };
  successRate: number | null;
  authorize: {
    total: number;
    failed: number;
  };
  failedEventsThisMonth: number;
  eventsByType: Record<string, number>;
  generatedAt: string;
  monthStart: string;
  daily: { day: string; success: number; failed: number }[];
  clients: OAuthStatsClient[];
  failureGroups: OAuthStatsFailureGroup[];
}

const formatCount = (value: number) => value.toLocaleString("zh-CN");

function auditHref(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `/admin/oauth/audit?${qs}` : "/admin/oauth/audit";
}

export default function OAuthStatsPage() {
  return (
    <RequirePermission permission="sso:read">
      <OAuthStatsContent />
    </RequirePermission>
  );
}

function OAuthStatsContent() {
  const { can } = useAdminPermissions();
  const canReadClients = can("sso:clients:read");
  const canWriteClients = can("sso:clients:write");
  const [stats, setStats] = useState<OAuthStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const takeLatest = useLatestRequest();

  const fetchStats = useCallback(
    async (refresh = false) => {
      const isLatest = takeLatest();
      setLoading(true);
      try {
        const data = await apiGet<OAuthStats>(
          `/api/admin/oauth/stats${refresh ? "?refresh=1" : ""}`
        );
        if (!isLatest()) return;
        setStats(data);
        setError("");
      } catch {
        if (!isLatest()) return;
        setError("统计信息加载失败，请重试");
      } finally {
        if (isLatest()) setLoading(false);
      }
    },
    [takeLatest]
  );

  useEffect(() => {
    deferInEffect(() => fetchStats(false));
  }, [fetchStats]);

  const initialLoading = loading && !stats;
  const monthStart = stats?.monthStart ?? "";

  const eventEntries = Object.entries(stats?.eventsByType ?? {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);
  const eventTotal = eventEntries.reduce((sum, [, count]) => sum + count, 0);
  const eventDistribution: AdminDistribution | null =
    stats && eventTotal > 0
      ? {
          key: "oauth-events",
          title: "本月事件类型分布",
          description: "点击柱条查看对应事件审计",
          total: eventTotal,
          items: eventEntries.map(([type, count]) => ({
            key: type,
            label: formatSsoEventShort(type),
            count,
            href: auditHref({ event: type, startDate: monthStart }),
          })),
        }
      : null;

  const isEmpty =
    !!stats &&
    stats.activeClients === 0 &&
    stats.activeSessions === 0 &&
    stats.activeRefreshTokens === 0 &&
    stats.events.thisMonth === 0 &&
    stats.daily.every((point) => point.success === 0 && point.failed === 0);

  const trendData = stats?.daily ?? [];
  const trendSummary = trendData.reduce(
    (acc, point) => ({
      success: acc.success + point.success,
      failed: acc.failed + point.failed,
    }),
    { success: 0, failed: 0 }
  );
  const todayTrend = trendData.length > 0 ? trendData[trendData.length - 1] : null;

  const valueSkeleton = <Skeleton className="h-6 w-12" />;
  const authorizeDescription = stats
    ? stats.authorize.total > 0
      ? `失败 ${formatCount(stats.authorize.failed)} / 共 ${formatCount(stats.authorize.total)} 次`
      : "本月暂无授权请求"
    : undefined;

  const overviewItems: StatStripItem[] = [
    {
      label: "活跃 Client",
      value: initialLoading ? valueSkeleton : formatCount(stats?.activeClients ?? 0),
      icon: <Boxes className="h-3.5 w-3.5" />,
      href: canReadClients ? "/admin/oauth-clients" : undefined,
    },
    {
      label: "活跃会话",
      value: initialLoading ? valueSkeleton : formatCount(stats?.activeSessions ?? 0),
      icon: <Activity className="h-3.5 w-3.5" />,
      href: "/admin/oauth/sessions",
    },
    {
      label: "活跃刷新令牌",
      value: initialLoading ? valueSkeleton : formatCount(stats?.activeRefreshTokens ?? 0),
      icon: <KeyRound className="h-3.5 w-3.5" />,
      href: "/admin/oauth/sessions",
    },
    {
      label: "本月授权成功率",
      value: initialLoading
        ? valueSkeleton
        : stats
          ? stats.successRate === null
            ? "—"
            : `${stats.successRate}%`
          : "—",
      description: authorizeDescription,
      icon: <ShieldCheck className="h-3.5 w-3.5" />,
      href: stats
        ? auditHref({
            event: "authorize",
            success: stats.authorize.failed > 0 ? "false" : undefined,
            startDate: monthStart,
          })
        : undefined,
    },
    {
      label: "今日事件",
      value: initialLoading ? valueSkeleton : formatCount(stats?.events.today ?? 0),
      icon: <Zap className="h-3.5 w-3.5" />,
    },
    {
      label: "本周事件",
      value: initialLoading ? valueSkeleton : formatCount(stats?.events.thisWeek ?? 0),
      icon: <CalendarDays className="h-3.5 w-3.5" />,
    },
    {
      label: "本月事件",
      value: initialLoading ? valueSkeleton : formatCount(stats?.events.thisMonth ?? 0),
      icon: <CalendarRange className="h-3.5 w-3.5" />,
      href: stats ? auditHref({ startDate: monthStart }) : undefined,
    },
  ];

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="SSO 统计概览"
        description="子项目接入、授权与失败情况总览"
        actions={
          <>
            {stats && (
              <span className="text-xs tabular-nums text-ink-muted">
                数据截至 {formatMonthDayTime(stats.generatedAt)}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={() => fetchStats(true)}
              loading={loading}
            >
              刷新
            </Button>
          </>
        }
      />

      <AdminHubTabs section="sso" />

      {error && !stats ? (
        <ErrorState
          title="统计加载失败"
          description={error}
          action={
            <Button variant="outline" size="sm" onClick={() => fetchStats(true)}>
              重试
            </Button>
          }
        />
      ) : (
        <>
          {error && stats && (
            <Alert
              tone="danger"
              density="sm"
              title="刷新失败"
              action={
                <Button variant="outline" size="sm" onClick={() => fetchStats(true)}>
                  重试
                </Button>
              }
            >
              当前展示上一次成功加载的数据。
            </Alert>
          )}

          {!initialLoading && isEmpty ? (
            <PanelCard>
              <Empty
                title="还没有任何 SSO 数据"
                description={
                  canWriteClients
                    ? "创建第一个 Client 开始接入 SSO"
                    : "创建 Client 后可在此查看接入与授权情况"
                }
                action={
                  canWriteClients ? (
                    <Button asChild size="sm" leftIcon={<Plus className="h-4 w-4" />}>
                      <Link href="/admin/oauth-clients/wizard">创建 Client</Link>
                    </Button>
                  ) : undefined
                }
                className="py-8"
              />
            </PanelCard>
          ) : (
            <>
              <PanelCard padding="sm" title="运行概览">
                <StatStrip items={overviewItems} layout="responsive" />
              </PanelCard>

              <div className="grid gap-4 xl:grid-cols-12">
                <div className="min-w-0 xl:col-span-7">
                  <PanelCard
                    title="近 7 日事件趋势"
                    description="成功与失败按自然日统计（UTC+8）"
                    descriptionClassName="min-h-10"
                    className="h-full"
                  >
                    {initialLoading ? (
                      <>
                        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <Skeleton className="h-3 w-28" />
                          <Skeleton className="h-3 w-28" />
                        </div>
                        <Skeleton className="h-48 w-full" />
                      </>
                    ) : (
                      <>
                        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 shrink-0 rounded-full bg-[var(--chart-1)]"
                            />
                            成功
                            <span className="font-medium tabular-nums text-ink">
                              今日 {formatCount(todayTrend?.success ?? 0)}
                            </span>
                            <span className="tabular-nums">
                              · 7 日 {formatCount(trendSummary.success)}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 shrink-0 rounded-full bg-[var(--chart-3)]"
                            />
                            失败
                            <span
                              className={
                                todayTrend?.failed
                                  ? "font-medium tabular-nums text-status-danger-fg"
                                  : "font-medium tabular-nums text-ink"
                              }
                            >
                              今日 {formatCount(todayTrend?.failed ?? 0)}
                            </span>
                            <span className="tabular-nums">
                              · 7 日 {formatCount(trendSummary.failed)}
                            </span>
                          </span>
                        </div>
                        <EventTrendChart data={trendData} className="h-48" />
                      </>
                    )}
                  </PanelCard>
                </div>
                <div className="min-w-0 xl:col-span-5">
                  {initialLoading ? (
                    <PanelCard
                      title="本月事件类型分布"
                      description="点击柱条查看对应事件审计"
                      descriptionClassName="min-h-10"
                      className="h-full"
                    >
                      <div className="space-y-3">
                        {[0, 1, 2, 3, 4, 5].map((index) => (
                          <Skeleton key={index} className="h-7 w-full" />
                        ))}
                      </div>
                    </PanelCard>
                  ) : eventDistribution ? (
                    <DistributionCard distribution={eventDistribution} />
                  ) : (
                    <PanelCard title="本月事件类型分布">
                      <Empty variant="plain" title="本月暂无 SSO 事件" className="py-8" />
                    </PanelCard>
                  )}
                </div>
              </div>

              {initialLoading ? (
                <PanelCard title="Client 运行状况">
                  <div className="grid gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
                    <div className="space-y-3">
                      {[0, 1, 2, 3, 4, 5].map((index) => (
                        <Skeleton key={index} className="h-8 w-full" />
                      ))}
                    </div>
                    <div className="space-y-3">
                      {[0, 1, 2, 3].map((index) => (
                        <Skeleton key={index} className="h-10 w-full" />
                      ))}
                    </div>
                  </div>
                </PanelCard>
              ) : stats ? (
                <ClientHealthPanel
                  clients={stats.clients}
                  failureGroups={stats.failureGroups}
                  failedEventsThisMonth={stats.failedEventsThisMonth}
                  monthStart={monthStart}
                  canReadClients={canReadClients}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </PageStack>
  );
}

function ClientHealthPanel({
  clients,
  failureGroups,
  failedEventsThisMonth,
  monthStart,
  canReadClients,
}: {
  clients: OAuthStatsClient[];
  failureGroups: OAuthStatsFailureGroup[];
  failedEventsThisMonth: number;
  monthStart: string;
  canReadClients: boolean;
}) {
  const visibleClients = clients.slice(0, 8);

  return (
    <PanelCard
      title="Client 运行状况"
      description="按本月事件量排序"
      action={
        canReadClients ? (
          <Link href="/admin/oauth-clients" className="text-xs text-brand-primary hover:underline">
            管理 Client
          </Link>
        ) : undefined
      }
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          {visibleClients.length === 0 ? (
            <Empty variant="plain" title="暂无 Client 活动" className="py-8" />
          ) : (
            <StaticTable ariaLabel="Client 运行情况" minWidth="560px">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="text-left"
                    title="Client 名称，点击查看该 Client 本月审计"
                  >
                    Client
                  </th>
                  <th scope="col" className="text-right" title="本月 SSO 审计事件总数">
                    本月事件
                  </th>
                  <th
                    scope="col"
                    className="text-right"
                    title="本月该 Client 的失败事件数（全部事件类型）"
                  >
                    失败
                  </th>
                  <th
                    scope="col"
                    className="text-right"
                    title="本月 authorize 事件成功率，右侧为授权次数"
                  >
                    授权成功率
                  </th>
                  <th scope="col" className="text-right" title="未撤销且未过期的 OAuth 会话">
                    活跃会话
                  </th>
                  <th scope="col" className="text-right" title="本月最近一次 SSO 事件时间">
                    最近活动
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleClients.map((client) => (
                  <tr key={client.clientId}>
                    <th scope="row" className="text-left font-normal">
                      <Link
                        href={auditHref({ clientId: client.clientId, startDate: monthStart })}
                        className="block max-w-[16rem] truncate text-ink hover:text-brand-primary hover:underline"
                        title={
                          client.clientName
                            ? `${client.clientName}（${client.clientId}）`
                            : client.clientId
                        }
                      >
                        {client.clientName || client.clientId}
                      </Link>
                    </th>
                    <td className="text-right tabular-nums">
                      {client.eventsThisMonth > 0 ? (
                        formatCount(client.eventsThisMonth)
                      ) : (
                        <span className="text-ink-muted">0</span>
                      )}
                    </td>
                    <td className="text-right tabular-nums">
                      {client.failedEvents > 0 ? (
                        <Link
                          href={auditHref({
                            clientId: client.clientId,
                            success: "false",
                            startDate: monthStart,
                          })}
                          className="font-medium text-status-danger-fg hover:underline"
                          title="查看该 Client 本月失败事件"
                        >
                          {formatCount(client.failedEvents)}
                        </Link>
                      ) : (
                        <span className="text-ink-muted">0</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {client.successRate === null ? (
                        <span className="text-ink-muted">—</span>
                      ) : (
                        <span
                          className="tabular-nums"
                          title={`本月授权 ${formatCount(client.authorizeTotal)} 次，失败 ${formatCount(
                            client.authorizeFailed
                          )} 次`}
                        >
                          {client.successRate}%
                          <span className="ml-1 text-xs text-ink-muted">
                            · {formatCount(client.authorizeTotal)} 次
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="text-right tabular-nums">
                      {client.activeSessions > 0 ? (
                        formatCount(client.activeSessions)
                      ) : (
                        <span className="text-ink-muted">0</span>
                      )}
                    </td>
                    <td className="text-right text-xs tabular-nums text-ink-muted">
                      {client.lastEventAt ? formatMonthDayTime(client.lastEventAt) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </StaticTable>
          )}
          {clients.length > visibleClients.length && (
            <p className="mt-2 text-xs text-ink-muted">
              仅显示前 {visibleClients.length} 个，共 {clients.length} 个有活动的 Client。
            </p>
          )}
        </section>

        <section className="min-w-0 border-t border-line pt-4 xl:border-l xl:border-t-0 xl:pl-5 xl:pt-0">
          <div className="flex min-h-8 items-center justify-between gap-2 border-b border-line bg-surface-muted px-2 text-xs text-ink-muted">
            <h3 className="font-medium text-ink">本月失败 Top</h3>
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap tabular-nums">
                本月 {formatCount(failedEventsThisMonth)} 次
              </span>
              {failedEventsThisMonth > 0 && (
                <Link
                  href={auditHref({ success: "false", startDate: monthStart })}
                  className="whitespace-nowrap text-brand-primary hover:underline"
                >
                  查看全部
                </Link>
              )}
            </div>
          </div>

          {failureGroups.length === 0 ? (
            <p className="py-6 text-sm text-ink-muted">本月暂无失败事件</p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {failureGroups.map((group) => (
                <li key={group.key}>
                  <Link
                    href={auditHref({
                      success: "false",
                      startDate: monthStart,
                      event: group.event,
                      clientId: group.clientId ?? undefined,
                    })}
                    className="group flex items-center justify-between gap-3 rounded-control px-2 py-2 transition-colors hover:bg-surface-subtle"
                  >
                    <p className="flex min-w-0 items-center gap-1.5">
                      <Badge variant="secondary">{formatSsoEventShort(group.event)}</Badge>
                      <span className="truncate text-sm text-ink group-hover:text-brand-primary">
                        {group.clientName || (group.clientId ? group.clientId : "系统 / 未归属")}
                      </span>
                    </p>
                    <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                      <span className="text-sm font-medium tabular-nums text-status-danger-fg">
                        {formatCount(group.count)} 次
                      </span>
                      <span className="text-xs tabular-nums text-ink-muted">
                        {group.lastAt ? formatMonthDayTime(group.lastAt) : "—"}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </PanelCard>
  );
}
