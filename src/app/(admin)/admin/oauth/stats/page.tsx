"use client";
import { Skeleton } from "@/components/ui/Skeleton";

/**
 * SSO 统计概览页
 * /admin/oauth/stats
 *
 * 展示活跃客户端/会话/刷新令牌、事件量趋势、授权成功率、事件类型分布
 * 仅 owner 角色可访问（API 层强制校验）
 */
import { useEffect, useState, useCallback } from "react";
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
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { apiGet } from "@/lib/api-client";
import type { AdminDistribution } from "@/lib/admin-stats-data";
import { DistributionCard } from "@/components/admin/charts/DistributionCard";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import {
  AdminHubTabs,
  ErrorState,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  SectionHeading,
  StatsCard,
} from "@/components/admin";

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
  eventsByType: Record<string, number>;
}

const EVENT_LABELS: Record<string, string> = {
  authorize: "授权请求",
  token: "令牌签发",
  introspect: "令牌校验",
  logout: "登出",
  userinfo: "用户信息",
  backchannel_logout: "回登通知",
  consent: "授权确认",
  status_change: "状态变更",
  profile_webhook: "资料变更推送",
};

const formatCount = (value: number) => value.toLocaleString("zh-CN");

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
  const [stats, setStats] = useState<OAuthStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchStats = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<OAuthStats>("/api/admin/oauth/stats");
      setStats(data);
      setError("");
    } catch {
      setError("统计信息加载失败，请重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    deferInEffect(fetchStats);
  }, [fetchStats]);

  const eventTotal = stats
    ? Object.values(stats.eventsByType).reduce((sum, count) => sum + count, 0)
    : 0;
  const eventDistribution: AdminDistribution | null =
    stats && eventTotal > 0
      ? {
          key: "oauth-events",
          title: "本月事件类型分布",
          total: eventTotal,
          items: Object.entries(stats.eventsByType)
            .filter(([, count]) => count > 0)
            .sort((a, b) => b[1] - a[1])
            .map(([type, count]) => ({
              key: type,
              label: EVENT_LABELS[type] || type,
              count,
            })),
        }
      : null;
  const isEmpty =
    !!stats &&
    stats.activeClients === 0 &&
    stats.activeSessions === 0 &&
    stats.activeRefreshTokens === 0 &&
    stats.events.thisMonth === 0;

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="SSO 统计概览"
        description="子项目接入与授权情况总览"
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            onClick={fetchStats}
            loading={loading}
          >
            刷新
          </Button>
        }
      />

      <AdminHubTabs section="sso" />

      {error ? (
        <ErrorState
          title="统计加载失败"
          description={error}
          action={
            <Button variant="outline" size="sm" onClick={fetchStats}>
              重试
            </Button>
          }
        />
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <SectionHeading title="运行概览" size="md" />
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatsCard
                title="活跃 Client"
                value={formatCount(stats?.activeClients ?? 0)}
                icon={<Boxes className="h-5 w-5" />}
                loading={loading}
                href={canReadClients ? "/admin/oauth-clients" : undefined}
              />
              <StatsCard
                title="活跃会话"
                value={formatCount(stats?.activeSessions ?? 0)}
                icon={<Activity className="h-5 w-5" />}
                loading={loading}
                href="/admin/oauth/sessions"
              />
              <StatsCard
                title="活跃刷新令牌"
                value={formatCount(stats?.activeRefreshTokens ?? 0)}
                icon={<KeyRound className="h-5 w-5" />}
                loading={loading}
                href="/admin/oauth/sessions"
              />
              <StatsCard
                title="本月授权成功率"
                value={
                  stats
                    ? stats.successRate === null
                      ? "—"
                      : `${stats.successRate}%`
                    : "—"
                }
                description={
                  stats
                    ? stats.successRate === null
                      ? "本月暂无授权事件"
                      : "本月 authorize 成功占比"
                    : undefined
                }
                icon={<ShieldCheck className="h-5 w-5" />}
                loading={loading}
                href="/admin/oauth/audit"
              />
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeading title="事件趋势" size="md" />
            <div className="grid gap-3 sm:grid-cols-3">
              <StatsCard
                title="今日事件"
                value={formatCount(stats?.events.today ?? 0)}
                icon={<Zap className="h-5 w-5" />}
                loading={loading}
              />
              <StatsCard
                title="本周事件"
                value={formatCount(stats?.events.thisWeek ?? 0)}
                icon={<CalendarDays className="h-5 w-5" />}
                loading={loading}
              />
              <StatsCard
                title="本月事件"
                value={formatCount(stats?.events.thisMonth ?? 0)}
                icon={<CalendarRange className="h-5 w-5" />}
                loading={loading}
              />
            </div>
          </section>

          {loading ? (
            <PanelCard title="本月事件类型分布">
              <div className="space-y-3">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="h-6 rounded bg-surface-muted" />
                ))}
              </div>
            </PanelCard>
          ) : isEmpty && !eventDistribution ? (
            <PanelCard>
              <Empty
                title="还没有任何 SSO 数据"
                description="创建第一个 Client 开始接入 SSO"
                action={
                  <Button asChild size="sm" leftIcon={<Plus className="h-4 w-4" />}>
                    <Link href="/admin/oauth-clients/wizard">创建 Client</Link>
                  </Button>
                }
                className="py-8"
              />
            </PanelCard>
          ) : eventDistribution ? (
            <DistributionCard distribution={eventDistribution} />
          ) : (
            <PanelCard title="本月事件类型分布">
              <Empty title="本月暂无 SSO 事件" className="py-8" />
            </PanelCard>
          )}
        </>
      )}
    </PageStack>
  );
}
