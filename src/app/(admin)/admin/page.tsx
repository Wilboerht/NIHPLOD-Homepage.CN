import Link from "next/link";
import { redirect } from "next/navigation";
import type { ComponentProps } from "react";
import {
  MessageSquare,
  Briefcase,
  Package,
  Key,
  MonitorStop,
  Shield,
  ShieldCheck,
  Users,
  UserCheck,
  TrendingUp,
  ClipboardCheck,
  Gift,
  BadgeCheck,
  ChevronRight,
} from "lucide-react";
import {
  StatStrip,
  ErrorState,
  PageHeader,
  PanelCard,
  DashboardModalCard,
  PendingQueue,
  SystemAlertsPanel,
  StatsCard,
  TrendPanel,
  type StatStripItem,
  type PendingQueueItem,
  type SystemAlert,
  type TrendSeries,
  PageStack,
} from "@/components/admin";
import { Empty } from "@/components/ui/Empty";
import { SecurityMonitor } from "@/components/admin/SecurityMonitor";
import { OwnerGovernanceCard } from "@/components/admin/OwnerGovernanceCard";
import { cn } from "@/lib/utils";
import { getCurrentAdmin } from "@/lib/auth";
import { getAdminStats, getSsoStats } from "@/lib/admin-stats";
import { getOwnerGovernanceData, getSecurityMonitorData } from "@/lib/admin-dashboard-governance";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { RecentMessagesList, RecentMessagesPreview } from "@/components/admin/RecentMessagesList";
import { DashboardStatsRefresh } from "@/components/admin/DashboardStatsRefresh";
import { ActionSummaryCard } from "@/components/admin/ActionSummaryCard";
import { DistributionCard } from "@/components/admin/charts/DistributionCard";
import { ActivityCalendar } from "@/components/admin/charts/ActivityCalendar";
import { DashboardAutoRefresh } from "@/components/admin/dashboard/DashboardAutoRefresh";

export default async function AdminDashboard() {
  // 服务端验证管理员身份，未登录直接重定向
  const admin = await getCurrentAdmin();
  if (!admin) {
    // reauth=1 让 middleware 放行登录页，避免失效 token 造成无限重定向
    redirect("/admin-login?reauth=1");
  }

  // 无 dashboard:read 权限（个人覆盖可撤销）时不渲染统计数据
  if (!hasAdminPermission(admin, "dashboard:read")) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2">
        <Shield className="h-10 w-10 text-ink-muted" />
        <p className="text-base font-medium text-ink-secondary">无权访问仪表盘</p>
        <p className="text-sm text-ink-muted">请联系超级管理员开通 dashboard:read 权限</p>
      </div>
    );
  }

  let stats;
  let statsError = false;
  try {
    stats = await getAdminStats(admin);
  } catch {
    statsError = true;
  }

  let ssoStats = null;
  if (hasAdminPermission(admin, "sso:read")) {
    try {
      ssoStats = await getSsoStats();
    } catch {
      // SSO 统计获取失败不阻断整个仪表盘
    }
  }

  const canMonitor =
    hasAdminPermission(admin, "audit:read") && hasAdminPermission(admin, "audit:sensitive:read");

  const [governanceResult, monitorResult] = await Promise.all([
    admin.role === "owner"
      ? getOwnerGovernanceData(admin).catch((error) => {
          apiConsole.error("[AdminDashboard] Owner 治理数据加载失败:", error);
          return "error" as const;
        })
      : Promise.resolve(null),
    canMonitor
      ? getSecurityMonitorData(admin).catch((error) => {
          apiConsole.error("[AdminDashboard] 安全监控数据加载失败:", error);
          return "error" as const;
        })
      : Promise.resolve(null),
  ]);

  const governanceData = governanceResult === "error" ? null : governanceResult;
  const governanceError = governanceResult === "error";
  const monitorData = monitorResult === "error" ? null : monitorResult;
  const monitorError = monitorResult === "error";

  // 业务待办：按权限裁剪，只展示有积压的队列
  const pendingQueueItems: PendingQueueItem[] = [];
  if (stats) {
    if (stats.unreadMessages !== undefined) {
      pendingQueueItems.push({
        key: "messages",
        label: "未读留言",
        count: stats.unreadMessages,
        href: "/admin/messages?status=unread",
        icon: MessageSquare,
        oldestAt: stats.unreadMessagesOldestAt,
      });
    }
    if (stats.pendingSpentAdjustments !== undefined) {
      pendingQueueItems.push({
        key: "spent",
        label: "消费补录待审",
        count: stats.pendingSpentAdjustments,
        href: "/admin/spent-adjustments?status=PENDING",
        icon: ClipboardCheck,
        oldestAt: stats.pendingSpentAdjustmentsOldestAt,
        amountYuan: stats.pendingSpentAmount,
      });
    }
    if (stats.pendingRedemptions !== undefined) {
      pendingQueueItems.push({
        key: "redemptions",
        label: "积分兑换待履约",
        count: stats.pendingRedemptions,
        href: "/admin/point-gifts?view=redemptions&tab=PENDING",
        icon: Gift,
        oldestAt: stats.pendingRedemptionsOldestAt,
      });
    }
    if (stats.pendingApplications !== undefined) {
      pendingQueueItems.push({
        key: "applications",
        label: "简历待处理",
        count: stats.pendingApplications,
        href: "/admin/applications?status=pending",
        icon: UserCheck,
        oldestAt: stats.pendingApplicationsOldestAt,
      });
    }
    if (stats.pendingApprovals !== undefined) {
      pendingQueueItems.push({
        key: "approvals",
        label: "待处理审批",
        count: stats.pendingApprovals,
        href: "/admin/approvals?status=PENDING",
        icon: BadgeCheck,
      });
    }
  }

  // 系统告警：与业务待办分开，只在有异常时出现
  const systemAlerts: SystemAlert[] = [];
  if (governanceError) {
    systemAlerts.push({
      key: "owner-governance",
      label: "Owner 治理数据加载失败",
      count: 1,
      href: "/admin/approvals",
    });
  }
  if (stats?.failedAccountDeletions !== undefined && stats.failedAccountDeletions > 0) {
    systemAlerts.push({
      key: "account-deletions",
      label: "注销执行失败",
      count: stats.failedAccountDeletions,
      href: "/admin/account-deletions",
    });
  }
  if (stats?.webhookFailures !== undefined && stats.webhookFailures > 0) {
    systemAlerts.push({
      key: "webhooks",
      label: "通知投递失败",
      count: stats.webhookFailures,
      href: "/admin/webhook-failures",
    });
  }
  if (stats?.cronFailures24h !== undefined && stats.cronFailures24h > 0) {
    systemAlerts.push({
      key: "cron",
      label: "定时任务失败",
      count: stats.cronFailures24h,
      href: "/admin/cron-tasks",
    });
  }
  if (stats?.pendingApprovalsExpiringSoon !== undefined && stats.pendingApprovalsExpiringSoon > 0) {
    systemAlerts.push({
      key: "approvals-expiring",
      label: "审批即将过期",
      count: stats.pendingApprovalsExpiringSoon,
      href: "/admin/approvals?status=PENDING&expiring=1",
    });
  }

  // 概览指标：按权限裁剪；每张卡片直达对应管理页
  const overviewCards: ComponentProps<typeof StatsCard>[] = [];
  if (stats?.totalUsers !== undefined) {
    overviewCards.push({
      title: "用户总数",
      value: stats.totalUsers.toLocaleString("zh-CN"),
      icon: <Users className="h-4 w-4" />,
      description:
        stats.newUsersToday && stats.newUsersToday > 0
          ? `今日 +${stats.newUsersToday.toLocaleString("zh-CN")}`
          : "今日 0",
      descriptionTone: stats.newUsersToday && stats.newUsersToday > 0 ? "positive" : "muted",
      href: "/admin/users",
    });
  }
  if (stats?.totalMessages !== undefined) {
    overviewCards.push({
      title: "留言总数",
      value: stats.totalMessages.toLocaleString("zh-CN"),
      icon: <MessageSquare className="h-4 w-4" />,
      description:
        stats.messagesToday && stats.messagesToday > 0
          ? `今日 +${stats.messagesToday.toLocaleString("zh-CN")}`
          : "今日 0",
      descriptionTone: stats.messagesToday && stats.messagesToday > 0 ? "positive" : "muted",
      href: "/admin/messages",
    });
  }
  if (stats?.products !== undefined) {
    const draftText =
      stats.draftProducts !== undefined ? `草稿 ${stats.draftProducts}` : "全部产品";
    const categoryText = stats.categories !== undefined ? ` · ${stats.categories} 个分类` : "";
    overviewCards.push({
      title: "产品总数",
      value: stats.products.toLocaleString("zh-CN"),
      icon: <Package className="h-4 w-4" />,
      description: `${draftText}${categoryText}`,
      href: "/admin/products",
    });
  }
  if (stats?.jobs !== undefined) {
    overviewCards.push({
      title: "在招职位",
      value: stats.jobs.toLocaleString("zh-CN"),
      icon: <Briefcase className="h-4 w-4" />,
      description:
        stats.newApplicationsThisWeek !== undefined
          ? stats.newApplicationsThisWeek > 0
            ? `本周 +${stats.newApplicationsThisWeek}`
            : "本周 0"
          : "已发布职位",
      descriptionTone:
        stats.newApplicationsThisWeek && stats.newApplicationsThisWeek > 0 ? "positive" : "muted",
      href: "/admin/jobs",
    });
  }

  // 第 5 个 KPI：优先展示当前最有行动价值的待办域
  if (stats?.pendingApplications !== undefined) {
    overviewCards.push({
      title: "简历待处理",
      value: stats.pendingApplications.toLocaleString("zh-CN"),
      icon: <UserCheck className="h-4 w-4" />,
      description:
        stats.newApplicationsThisWeek !== undefined
          ? `本周新增 ${stats.newApplicationsThisWeek.toLocaleString("zh-CN")} 份`
          : "待处理简历",
      href: "/admin/applications?status=pending&view=list",
    });
  } else if (stats?.pendingSpentAdjustments !== undefined) {
    overviewCards.push({
      title: "消费待审",
      value: stats.pendingSpentAdjustments.toLocaleString("zh-CN"),
      icon: <ClipboardCheck className="h-4 w-4" />,
      description:
        stats.pendingSpentAmount !== undefined
          ? `申报 ¥${stats.pendingSpentAmount.toLocaleString("zh-CN")}`
          : "消费补录待审核",
      href: "/admin/spent-adjustments?status=PENDING",
    });
  } else if (stats?.pendingRedemptions !== undefined) {
    overviewCards.push({
      title: "兑换待履约",
      value: stats.pendingRedemptions.toLocaleString("zh-CN"),
      icon: <Gift className="h-4 w-4" />,
      description: "积分兑换待发货",
      href: "/admin/point-gifts?view=redemptions&tab=PENDING",
    });
  } else if (stats?.pendingApprovals !== undefined) {
    overviewCards.push({
      title: "待审批",
      value: stats.pendingApprovals.toLocaleString("zh-CN"),
      icon: <BadgeCheck className="h-4 w-4" />,
      description:
        stats.pendingApprovalsExpiringSoon && stats.pendingApprovalsExpiringSoon > 0
          ? `${stats.pendingApprovalsExpiringSoon} 项即将过期`
          : "Owner 审批中心",
      href: "/admin/approvals?status=PENDING",
    });
  }

  const ssoItems: StatStripItem[] = ssoStats
    ? [
        {
          label: "活跃客户端",
          value: ssoStats.activeClients.toLocaleString("zh-CN"),
          icon: <Key className="h-3.5 w-3.5" />,
          description: "已启用的 OAuth 客户端",
        },
        {
          label: "活跃会话",
          value: ssoStats.activeSessions.toLocaleString("zh-CN"),
          icon: <MonitorStop className="h-3.5 w-3.5" />,
          description: "当前在线的 SSO 会话",
        },
        {
          label: "今日事件",
          value: ssoStats.todayEvents.toLocaleString("zh-CN"),
          icon: <TrendingUp className="h-3.5 w-3.5" />,
          description: "授权 / Token / 登出等",
        },
        {
          label: "本月成功率",
          value: ssoStats.successRate === null ? "—" : `${ssoStats.successRate}%`,
          icon: <ShieldCheck className="h-3.5 w-3.5" />,
          description: "authorize 成功占比",
        },
      ]
    : [];

  const recentMessages = stats?.recentMessages;
  const showRecentMessages = recentMessages !== undefined;
  const twoColumnBottom = showRecentMessages && !!ssoStats;
  const hasPendingQueues = pendingQueueItems.length > 0;
  const pendingTotal = pendingQueueItems.reduce((sum, item) => sum + item.count, 0);
  const actionHref =
    [...pendingQueueItems].sort((a, b) => b.count - a.count)[0]?.href ?? "/admin/approvals";
  const hasGovernanceCard = Boolean(governanceData);
  const hasSecurityCard = canMonitor && (Boolean(monitorData) || monitorError);
  const trendDays =
    stats?.userTrend?.days ??
    stats?.messageTrend?.days ??
    stats?.spentTrend?.days ??
    stats?.redemptionTrend?.days ??
    [];
  const trendSeries: TrendSeries[] = [];
  if (stats?.userTrend) {
    trendSeries.push({ key: "users", label: "新增用户", values: stats.userTrend.values });
  }
  if (stats?.messageTrend) {
    trendSeries.push({ key: "messages", label: "新增留言", values: stats.messageTrend.values });
  }
  if (stats?.spentTrend) {
    trendSeries.push({ key: "spent", label: "消费申报", values: stats.spentTrend.values });
  }
  if (stats?.redemptionTrend) {
    trendSeries.push({
      key: "redemptions",
      label: "积分兑换",
      values: stats.redemptionTrend.values,
    });
  }
  const statsUpdatedAt = stats?.generatedAt
    ? new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(stats.generatedAt))
    : null;

  return (
    <PageStack>
      <PageHeader
        title="仪表盘"
        description={
          statsUpdatedAt
            ? `待办优先；统计更新于 ${statsUpdatedAt}`
            : "待办优先；治理、监控与历史记录点击查看"
        }
        actions={<DashboardStatsRefresh />}
      />

      {systemAlerts.length > 0 && <SystemAlertsPanel alerts={systemAlerts} />}

      {statsError || !stats ? (
        <ErrorState
          title="业务统计加载失败"
          description="无法获取仪表盘统计数据，请稍后重试"
          icon={<TrendingUp className="h-6 w-6" aria-hidden="true" />}
          action={
            <a
              href="/admin"
              className="inline-flex h-8 items-center justify-center rounded-control bg-brand-primary px-4 text-sm font-medium text-white transition-colors hover:bg-brand-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2 max-sm:min-h-11"
            >
              重新加载
            </a>
          }
        />
      ) : (
        <>
          {hasPendingQueues && <PendingQueue items={pendingQueueItems} />}

          {(overviewCards.length > 0 || hasPendingQueues) && (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
              {overviewCards.map((card) => (
                <StatsCard key={card.title} {...card} />
              ))}
              <ActionSummaryCard
                count={pendingTotal}
                href={actionHref}
                hint={
                  pendingTotal > 0
                    ? `${pendingQueueItems.filter((item) => item.count > 0).length} 个队列`
                    : undefined
                }
              />
            </div>
          )}

          {(stats.distributions?.length ?? 0) > 0 && (
            <div
              className={cn(
                "grid grid-cols-1 gap-4",
                (stats.distributions?.length ?? 0) === 2
                  ? "lg:grid-cols-2"
                  : (stats.distributions?.length ?? 0) >= 3
                    ? "lg:grid-cols-3"
                    : ""
              )}
            >
              {(stats.distributions ?? []).slice(0, 3).map((distribution) => (
                <DistributionCard key={distribution.key} distribution={distribution} />
              ))}
            </div>
          )}

          {trendSeries.length > 0 && <TrendPanel days={trendDays} series={trendSeries} />}

          {stats.activity && stats.activity.metrics.length > 0 && (
            <PanelCard
              title="用户与操作日历"
              description="近一年每日活动；颜色越深表示当天越多，点击指标切换。"
            >
              <ActivityCalendar activity={stats.activity} />
            </PanelCard>
          )}
        </>
      )}

      {stats && <DashboardAutoRefresh generatedAt={stats.generatedAt} />}

      {/* 治理与监控：卡片仅展示摘要，点击打开弹窗查看完整内容 */}
      {(hasGovernanceCard || hasSecurityCard) && (
        <div
          className={cn(
            "grid grid-cols-1 gap-4",
            hasGovernanceCard && hasSecurityCard && "lg:grid-cols-2"
          )}
        >
          {hasGovernanceCard && <OwnerGovernanceCard data={governanceData} />}
          {hasSecurityCard && <SecurityMonitor data={monitorData} error={monitorError} />}
        </div>
      )}

      {/* 最近留言 + SSO 概览：首屏展示摘要，完整内容点击查看 */}
      {(showRecentMessages || ssoStats) && (
        <div className={cn("grid grid-cols-1 gap-4", twoColumnBottom && "lg:grid-cols-3")}>
          {showRecentMessages && (
            <DashboardModalCard
              title="最近留言"
              icon={<MessageSquare className="h-4 w-4 text-ink-muted" />}
              summary={`未读 ${stats?.unreadMessages ?? 0} · 最近 ${recentMessages?.length ?? 0} 条`}
              preview={<RecentMessagesPreview messages={recentMessages ?? []} />}
              className={cn(twoColumnBottom && "lg:col-span-2")}
              modalSize="lg"
            >
              <div className="mb-2 flex justify-end">
                <Link href="/admin/messages" className="text-xs text-brand-primary hover:underline">
                  查看全部
                </Link>
              </div>
              {recentMessages && recentMessages.length > 0 ? (
                <RecentMessagesList messages={recentMessages} />
              ) : (
                <Empty title="暂无留言" className="py-10" />
              )}
            </DashboardModalCard>
          )}

          {ssoStats && (
            <DashboardModalCard
              title="SSO 概览"
              icon={<Shield className="h-4 w-4 text-ink-muted" />}
              summary="OAuth 客户端、会话与今日事件概览"
              preview={<StatStrip items={ssoItems} layout="grid" />}
              modalSize="lg"
            >
              <StatStrip items={ssoItems} layout="strip" />
              <Link
                href="/admin/oauth/stats"
                className="mt-3 inline-flex items-center gap-1 text-xs text-brand-primary hover:underline"
              >
                查看完整统计
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </DashboardModalCard>
          )}
        </div>
      )}

      {/* 有 dashboard:read 但没有任何可查看域时避免空白页 */}
      {stats &&
        !statsError &&
        !hasPendingQueues &&
        overviewCards.length === 0 &&
        !showRecentMessages &&
        !ssoStats &&
        systemAlerts.length === 0 && (
          <PanelCard padding="none">
            <Empty
              className="py-12"
              title="暂无可查看的统计"
              description="请联系超级管理员分配权限"
            />
          </PanelCard>
        )}
    </PageStack>
  );
}
