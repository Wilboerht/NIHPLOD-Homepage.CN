import Link from "next/link";
import { cache, type ReactNode } from "react";
import {
  BadgeCheck,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Flag,
  Gift,
  MessageSquare,
  Package,
  RotateCcw,
  Shield,
  TrendingUp,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { AdminUser } from "@/types/auth";
import {
  getAdminActivity,
  getAdminBaseStats,
  getAdminInsights,
  getSsoStats,
} from "@/lib/admin-stats";
import { getOwnerGovernanceData, getSecurityMonitorData } from "@/lib/admin-dashboard-governance";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { apiConsole } from "@/lib/logger";
import { cn } from "@/lib/utils";
import {
  DashboardModalCard,
  ErrorState,
  PageHeader,
  PanelCard,
  PendingQueue,
  StatStrip,
  SystemAlertsPanel,
  TrendPanel,
  type PendingQueueItem,
  type StatStripItem,
  type SystemAlert,
  type TrendSeries,
} from "@/components/admin";
import { Empty } from "@/components/ui/Empty";
import { ActivityCalendar } from "@/components/admin/charts/ActivityCalendar";
import { DistributionCard } from "@/components/admin/charts/DistributionCard";
import { DashboardStatsRefresh } from "@/components/admin/DashboardStatsRefresh";
import { OwnerGovernanceCard } from "@/components/admin/OwnerGovernanceCard";
import { RecentMessagesList, RecentMessagesPreview } from "@/components/admin/RecentMessagesList";
import { SecurityMonitor } from "@/components/admin/SecurityMonitor";
import { DashboardAutoRefresh } from "./DashboardAutoRefresh";
import { DashboardViewTabs } from "./DashboardViewTabs";
import type { DashboardView } from "./dashboard-views";

const getBaseStatsForRequest = cache(getAdminBaseStats);
const getInsightsForRequest = cache(getAdminInsights);
const getActivityForRequest = cache(getAdminActivity);
const getSsoStatsForRequest = cache(getSsoStats);

type AdminBaseStats = Awaited<ReturnType<typeof getAdminBaseStats>>;

type DashboardOverviewMetric = {
  title: string;
  value: string;
  icon: ReactNode;
  description: ReactNode;
  descriptionTone?: "muted" | "positive";
  href: string;
};

interface PendingQueueConfig {
  key: string;
  label: string;
  href: string;
  icon: LucideIcon;
  /** 该队列的待处理数量字段 */
  stat: keyof AdminBaseStats;
  /** 最早一条待处理记录时间字段（用于积压时长） */
  oldest?: keyof AdminBaseStats;
  /** 申报金额字段（元） */
  amount?: keyof AdminBaseStats;
}

/** 待办队列唯一配置：页头汇总与队列卡片共用，避免两处字段清单漂移 */
const PENDING_QUEUES: PendingQueueConfig[] = [
  {
    key: "messages",
    label: "未读留言",
    href: "/admin/messages?status=unread",
    icon: MessageSquare,
    stat: "unreadMessages",
    oldest: "unreadMessagesOldestAt",
  },
  {
    key: "spent",
    label: "消费补录待审",
    href: "/admin/spent-adjustments?status=PENDING",
    icon: ClipboardCheck,
    stat: "pendingSpentAdjustments",
    oldest: "pendingSpentAdjustmentsOldestAt",
    amount: "pendingSpentAmount",
  },
  {
    key: "redemptions",
    label: "积分兑换待履约",
    href: "/admin/point-gifts?view=redemptions&tab=PENDING",
    icon: Gift,
    stat: "pendingRedemptions",
    oldest: "pendingRedemptionsOldestAt",
  },
  {
    key: "approvals",
    label: "待处理审批",
    href: "/admin/approvals?status=PENDING",
    icon: BadgeCheck,
    stat: "pendingApprovals",
  },
  {
    key: "applications",
    label: "待处理简历",
    href: "/admin/applications?status=pending",
    icon: FileText,
    stat: "pendingApplications",
    oldest: "pendingApplicationsOldestAt",
  },
  {
    key: "after-sales",
    label: "售后处理中",
    href: "/admin/redemption-after-sales?status=ACTIVE",
    icon: RotateCcw,
    stat: "pendingAfterSales",
    oldest: "pendingAfterSalesOldestAt",
  },
  {
    key: "ba-complaints",
    label: "BA 举报待处理",
    href: "/admin/messages?source=ba&status=PENDING",
    icon: Flag,
    stat: "pendingBaComplaints",
  },
];

/** 汇总当前管理员可见的待办队列；known 为实际返回的队列数（无权限的字段为 undefined） */
function summarizePendingQueues(stats: AdminBaseStats): { total: number; known: number } {
  let total = 0;
  let known = 0;
  for (const queue of PENDING_QUEUES) {
    const value = stats[queue.stat];
    if (typeof value === "number") {
      known += 1;
      total += value;
    }
  }
  return { total, known };
}

function buildPendingQueueItems(stats: AdminBaseStats): PendingQueueItem[] {
  return PENDING_QUEUES.flatMap((queue) => {
    const count = stats[queue.stat];
    if (typeof count !== "number") return [];
    const oldestAt = queue.oldest ? stats[queue.oldest] : undefined;
    const amountYuan = queue.amount ? stats[queue.amount] : undefined;
    return [
      {
        key: queue.key,
        label: queue.label,
        count,
        href: queue.href,
        icon: queue.icon,
        oldestAt: typeof oldestAt === "string" ? oldestAt : undefined,
        amountYuan: typeof amountYuan === "number" ? amountYuan : undefined,
      },
    ];
  });
}

export async function DashboardHeaderSection({
  admin,
  view,
}: {
  admin: AdminUser;
  view: DashboardView;
}) {
  let updatedAt: string | null = null;
  let generatedAt: string | undefined;
  let queues: { total: number; known: number } | null = null;
  try {
    const stats = await getBaseStatsForRequest(admin);
    generatedAt = stats.generatedAt;
    if (stats.generatedAt) {
      updatedAt = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(stats.generatedAt));
    }
    queues = summarizePendingQueues(stats);
  } catch {
    // 统计失败时保留静态页头，具体错误由概览区展示
  }

  const allClear = queues !== null && queues.known > 0 && queues.total === 0;
  const description = allClear ? (
    <span className="inline-flex items-center gap-1.5">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-status-success-fg" aria-hidden="true" />
      <span>待办已清零{updatedAt ? ` · 统计更新于 ${updatedAt}` : ""}</span>
    </span>
  ) : updatedAt ? (
    `待办优先；统计更新于 ${updatedAt}`
  ) : (
    "待办优先；治理、监控与历史记录点击查看"
  );

  return (
    <>
      <PageHeader
        title="仪表盘"
        description={description}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <DashboardViewTabs value={view} />
            <DashboardStatsRefresh />
          </div>
        }
      />
      <DashboardAutoRefresh generatedAt={generatedAt} />
    </>
  );
}

export async function DashboardOverviewSection({ admin }: { admin: AdminUser }) {
  let stats: Awaited<ReturnType<typeof getAdminBaseStats>> | null = null;
  try {
    stats = await getBaseStatsForRequest(admin);
  } catch {
    stats = null;
  }

  if (!stats) {
    return (
      <ErrorState
        title="业务统计加载失败"
        description="无法获取仪表盘统计数据，请稍后重试"
        icon={<TrendingUp className="h-6 w-6" aria-hidden="true" />}
        action={
          <Link
            href="/admin"
            className="inline-flex h-8 items-center justify-center rounded-control bg-brand-primary px-4 text-sm font-medium text-white transition-colors hover:bg-brand-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2 max-sm:min-h-11"
          >
            重新加载
          </Link>
        }
      />
    );
  }

  const pendingQueueItems = buildPendingQueueItems(stats);

  const systemAlerts: SystemAlert[] = [];
  if (stats.failedAccountDeletions !== undefined && stats.failedAccountDeletions > 0) {
    systemAlerts.push({
      key: "account-deletions",
      label: "注销执行失败",
      count: stats.failedAccountDeletions,
      href: "/admin/account-deletions",
    });
  }
  if (stats.webhookFailures !== undefined && stats.webhookFailures > 0) {
    systemAlerts.push({
      key: "webhooks",
      label: "通知投递失败",
      count: stats.webhookFailures,
      href: "/admin/webhook-failures",
    });
  }
  if (stats.cronFailures24h !== undefined && stats.cronFailures24h > 0) {
    systemAlerts.push({
      key: "cron",
      label: "定时任务失败",
      count: stats.cronFailures24h,
      href: "/admin/cron-tasks",
    });
  }
  if (stats.pendingApprovalsExpiringSoon !== undefined && stats.pendingApprovalsExpiringSoon > 0) {
    systemAlerts.push({
      key: "approvals-expiring",
      label: "审批即将过期",
      count: stats.pendingApprovalsExpiringSoon,
      href: "/admin/approvals?status=PENDING&expiring=1",
    });
  }

  const overviewCards: DashboardOverviewMetric[] = [];
  if (stats.totalUsers !== undefined) {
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
  if (stats.totalMessages !== undefined) {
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
  if (stats.products !== undefined) {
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

  return (
    <>
      {systemAlerts.length > 0 && <SystemAlertsPanel alerts={systemAlerts} />}
      <PendingQueue items={pendingQueueItems} />

      {overviewCards.length > 0 && (
        <PanelCard padding="sm">
          <div
            className={cn(
              "grid grid-cols-1 divide-y divide-line sm:divide-x sm:divide-y-0",
              overviewCards.length === 1
                ? "sm:grid-cols-1"
                : overviewCards.length === 2
                  ? "sm:grid-cols-2"
                  : "sm:grid-cols-3"
            )}
          >
            {overviewCards.map((card) => (
              <Link
                key={card.title}
                href={card.href}
                className="group flex min-w-0 items-center gap-3 rounded-control px-3 py-3 transition-colors first:pt-0 last:pb-0 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2 sm:px-4 sm:py-0 sm:first:pl-0 sm:last:pr-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-xs text-ink-muted">{card.title}</span>
                    <span className="text-2xl font-semibold tabular-nums tracking-tight text-ink">
                      {card.value}
                    </span>
                  </div>
                  <p
                    className={cn(
                      "mt-0.5 truncate text-xs",
                      card.descriptionTone === "positive"
                        ? "text-status-success-fg"
                        : "text-ink-muted"
                    )}
                  >
                    {card.description}
                  </p>
                </div>
                <span
                  className="shrink-0 text-ink-muted [&_svg]:h-4 [&_svg]:w-4"
                  aria-hidden="true"
                >
                  {card.icon}
                </span>
              </Link>
            ))}
          </div>
        </PanelCard>
      )}
    </>
  );
}

export async function DashboardDistributionsSection({ admin }: { admin: AdminUser }) {
  let distributions: Awaited<ReturnType<typeof getAdminInsights>>["distributions"] = [];
  try {
    distributions = (await getInsightsForRequest(admin)).distributions ?? [];
  } catch {
    return null;
  }
  if (distributions.length === 0) return null;

  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-4",
        distributions.length === 2
          ? "lg:grid-cols-2"
          : distributions.length >= 3
            ? "lg:grid-cols-3"
            : ""
      )}
    >
      {distributions.map((distribution) => (
        <DistributionCard key={distribution.key} distribution={distribution} />
      ))}
    </div>
  );
}

export async function DashboardTrendSection({ admin }: { admin: AdminUser }) {
  let base: Awaited<ReturnType<typeof getAdminBaseStats>> | null = null;
  try {
    base = await getBaseStatsForRequest(admin);
  } catch {
    return null;
  }

  const trendDays =
    base?.userTrend?.days ??
    base?.messageTrend?.days ??
    base?.spentTrend?.days ??
    base?.redemptionTrend?.days ??
    [];
  const trendSeries: TrendSeries[] = [];
  if (base?.userTrend) {
    trendSeries.push({ key: "users", label: "新增用户", values: base.userTrend.values });
  }
  if (base?.messageTrend) {
    trendSeries.push({ key: "messages", label: "新增留言", values: base.messageTrend.values });
  }
  if (base?.spentTrend) {
    trendSeries.push({ key: "spent", label: "消费申报", values: base.spentTrend.values });
  }
  if (base?.redemptionTrend) {
    trendSeries.push({
      key: "redemptions",
      label: "积分兑换",
      values: base.redemptionTrend.values,
    });
  }

  if (trendSeries.length === 0) return null;

  return <TrendPanel days={trendDays} series={trendSeries} />;
}

export async function DashboardActivitySection({ admin }: { admin: AdminUser }) {
  let activity: Awaited<ReturnType<typeof getAdminActivity>> = null;
  try {
    activity = await getActivityForRequest(admin);
  } catch {
    return null;
  }
  if (!activity || activity.metrics.length === 0) return null;

  return (
    <PanelCard title="用户与操作日历">
      <ActivityCalendar activity={activity} />
    </PanelCard>
  );
}

export async function DashboardGovernanceSection({ admin }: { admin: AdminUser }) {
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
  const hasGovernanceCard = Boolean(governanceData);
  const hasSecurityCard = canMonitor && (Boolean(monitorData) || monitorError);

  if (!hasGovernanceCard && !hasSecurityCard && !governanceError) return null;

  return (
    <>
      {governanceError && (
        <SystemAlertsPanel
          alerts={[
            {
              key: "owner-governance",
              label: "Owner 治理数据加载失败",
              count: 1,
              href: "/admin/approvals",
            },
          ]}
        />
      )}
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
    </>
  );
}

export async function DashboardBottomSection({ admin }: { admin: AdminUser }) {
  const [base, ssoStats] = await Promise.all([
    getBaseStatsForRequest(admin).catch(() => null),
    hasAdminPermission(admin, "sso:read")
      ? getSsoStatsForRequest().catch(() => null)
      : Promise.resolve(null),
  ]);

  const recentMessages = base?.recentMessages;
  const showRecentMessages = recentMessages !== undefined;
  const twoColumnBottom = showRecentMessages && !!ssoStats;

  if (!showRecentMessages && !ssoStats) return null;

  const ssoItems: StatStripItem[] = ssoStats
    ? [
        {
          label: "活跃客户端",
          value: ssoStats.activeClients.toLocaleString("zh-CN"),
          icon: <Shield className="h-3.5 w-3.5" />,
          description: "已启用的 OAuth 客户端",
        },
        {
          label: "活跃会话",
          value: ssoStats.activeSessions.toLocaleString("zh-CN"),
          icon: <Shield className="h-3.5 w-3.5" />,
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
          icon: <Shield className="h-3.5 w-3.5" />,
          description: "authorize 成功占比",
        },
      ]
    : [];

  return (
    <div className={cn("grid grid-cols-1 gap-4", twoColumnBottom && "lg:grid-cols-3")}>
      {showRecentMessages && (
        <DashboardModalCard
          title="最近留言"
          icon={<MessageSquare className="h-4 w-4 text-ink-muted" />}
          summary={`未读 ${base?.unreadMessages ?? 0} · 最近 ${recentMessages?.length ?? 0} 条`}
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
  );
}
