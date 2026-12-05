/**
 * 管理员仪表盘统计数据
 *
 * 使用方：Server Component src/app/(admin)/admin/page.tsx
 *
 * 安全要求：服务端必须按当前管理员的有效权限裁剪返回字段，
 * 不能因为拥有 dashboard:read 就把留言/用户/商品/职位数据一并返回。
 *
 * 口径说明：站内没有订单/支付，产品均为站外购买链接。
 * 这里的“消费补录”仅代表用户站外消费申报/同步，用于会员等级与积分，不代表站内营收。
 */
import { unstable_cache } from "next/cache";
import prisma from "./prisma";
import { getSsoOverview } from "./sso-overview";
import { hasAdminPermission } from "./admin-permissions";
import { apiConsole } from "./logger";
import type { AdminUser } from "@/types/auth";
import { getUtc8DateKey, getUtc8DayStart, getUtc8WeekStartMonday } from "./timezone";
import {
  buildAdminStatsData,
  type AdminStatsData,
  type AdminStatsSnapshot,
} from "./admin-stats-data";

export type { AdminStatsData, AdminStatsSnapshot, RecentMessageRecord } from "./admin-stats-data";

export interface SsoStatsData {
  activeClients: number;
  activeSessions: number;
  todayEvents: number;
  /** 本月 authorize 成功率；无授权事件时为 null（展示为 —） */
  successRate: number | null;
}

const STATS_REVALIDATE = parseInt(process.env.ADMIN_STATS_CACHE_TTL ?? "", 10) || 300;
const STATS_CACHE_TAGS = ["admin-stats"];

const toIsoString = (value: Date | null | undefined): string | undefined =>
  value ? value.toISOString() : undefined;

/** 聚合统计快照（不含留言内容等 PII）；导出给只读冒烟脚本复用 */
export async function collectAdminStatsSnapshot(): Promise<AdminStatsSnapshot> {
  const now = new Date();
  const dayStart = getUtc8DayStart(now);
  const weekStart = getUtc8WeekStartMonday(now);
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const [
    productsCount,
    categoriesCount,
    draftProductsCount,
    jobsCount,
    totalUsersCount,
    newUsersTodayCount,
    totalMessagesCount,
    messagesTodayCount,
    unreadMessagesAgg,
    pendingSpentAgg,
    pendingRedemptionsAgg,
    pendingApplicationsAgg,
    newApplicationsThisWeekCount,
    failedAccountDeletionsCount,
    webhookFailuresCount,
    cronFailures24hCount,
    membershipCounts,
    applicationStatusCounts,
    redemptionStatusCounts,
    spentStatusCounts,
    messageReadCounts,
  ] = await Promise.all([
    prisma.product.count(),
    prisma.category.count(),
    prisma.product.count({ where: { published: false } }),
    prisma.job.count({ where: { published: true } }),
    prisma.user.count({ where: { status: { not: "DELETED" } } }),
    prisma.user.count({
      where: { createdAt: { gte: dayStart }, status: { not: "DELETED" } },
    }),
    prisma.contactMessage.count(),
    prisma.contactMessage.count({ where: { createdAt: { gte: dayStart } } }),
    prisma.contactMessage.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { read: false },
    }),
    prisma.spentAdjustmentApplication.aggregate({
      _count: true,
      _min: { createdAt: true },
      _sum: { amountClaimed: true },
      where: { status: "PENDING" },
    }),
    prisma.pointRedemption.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { status: "PENDING" },
    }),
    prisma.jobApplication.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { status: "pending" },
    }),
    prisma.jobApplication.count({ where: { createdAt: { gte: weekStart } } }),
    prisma.accountDeletionRequest.count({ where: { status: "FAILED" } }),
    Promise.all([
      prisma.webhookDeliveryFailure.count(),
      prisma.backchannelLogoutFailure.count(),
    ]).then(([webhook, backchannel]) => webhook + backchannel),
    prisma.cronTaskRun.count({
      where: {
        startedAt: { gte: last24h },
        OR: [{ status: { in: ["FAILED", "TIMEOUT"] } }, { status: null, success: false }],
      },
    }),
    prisma.user.groupBy({
      by: ["membershipLevel"],
      _count: { _all: true },
      where: { status: { not: "DELETED" } },
    }),
    prisma.jobApplication.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.pointRedemption.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.spentAdjustmentApplication.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.contactMessage.groupBy({ by: ["read"], _count: { _all: true } }),
  ]);

  const DAY_MS = 24 * 60 * 60 * 1000;
  const trendDays = Array.from({ length: 7 }, (_, index) =>
    getUtc8DateKey(new Date(dayStart.getTime() - (6 - index) * DAY_MS))
  );
  const trendStart = new Date(dayStart.getTime() - 6 * DAY_MS);
  const countByDay = (rows: { createdAt: Date }[]): number[] => {
    const counts = new Map<string, number>(trendDays.map((day) => [day, 0]));
    for (const row of rows) {
      const key = getUtc8DateKey(row.createdAt);
      if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return trendDays.map((day) => counts.get(day) ?? 0);
  };
  const [userTrendRows, messageTrendRows, spentTrendRows, redemptionTrendRows] = await Promise.all([
    prisma.user.findMany({
      where: { createdAt: { gte: trendStart }, status: { not: "DELETED" } },
      select: { createdAt: true },
    }),
    prisma.contactMessage.findMany({
      where: { createdAt: { gte: trendStart } },
      select: { createdAt: true },
    }),
    prisma.spentAdjustmentApplication.findMany({
      where: { createdAt: { gte: trendStart } },
      select: { createdAt: true },
    }),
    prisma.pointRedemption.findMany({
      where: { createdAt: { gte: trendStart } },
      select: { createdAt: true },
    }),
  ]);

  const activityEndDay = dayStart;
  const activityStartDay = new Date(dayStart.getTime() - 364 * DAY_MS);
  const activityStart = getUtc8DateKey(activityStartDay);
  const activityEnd = getUtc8DateKey(activityEndDay);
  const activityDays = Array.from({ length: 365 }, (_, index) => ({
    date: getUtc8DateKey(new Date(activityStartDay.getTime() + index * DAY_MS)),
    users: 0,
    actions: 0,
    messages: 0,
  }));
  const activityByDate = new Map(activityDays.map((day) => [day.date, day]));
  let activityUserRows: { day: string; count: bigint }[] = [];
  let activityMessageRows: { day: string; count: bigint }[] = [];
  let activityActionRows: { day: string; count: bigint }[] = [];
  try {
    [activityUserRows, activityMessageRows, activityActionRows] = await Promise.all([
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
      SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
             count(*)::bigint AS count
      FROM "User"
      WHERE "createdAt" >= ${activityStartDay} AND "status" <> 'DELETED'
      GROUP BY 1
    `,
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
      SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
             count(*)::bigint AS count
      FROM "ContactMessage"
      WHERE "createdAt" >= ${activityStartDay}
      GROUP BY 1
    `,
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
      SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
             count(*)::bigint AS count
      FROM "AuditLog"
      WHERE "createdAt" >= ${activityStartDay}
        AND "actorType" IN ('ADMIN', 'SYSTEM', 'INTEGRATION')
      GROUP BY 1
    `,
    ]);
  } catch (error) {
    apiConsole.warn("[AdminStats] 365 天活动聚合失败，仪表盘将展示空日历", error);
  }
  for (const row of activityUserRows) {
    const target = activityByDate.get(row.day);
    if (target) target.users = Number(row.count);
  }
  for (const row of activityMessageRows) {
    const target = activityByDate.get(row.day);
    if (target) target.messages = Number(row.count);
  }
  for (const row of activityActionRows) {
    const target = activityByDate.get(row.day);
    if (target) target.actions = Number(row.count);
  }

  return {
    productsCount,
    categoriesCount,
    draftProductsCount,
    jobsCount,
    totalUsersCount,
    newUsersTodayCount,
    totalMessagesCount,
    messagesTodayCount,
    unreadMessagesCount: unreadMessagesAgg._count,
    unreadMessagesOldestAt: toIsoString(unreadMessagesAgg._min.createdAt),
    pendingSpentAdjustmentsCount: pendingSpentAgg._count,
    pendingSpentAmount: pendingSpentAgg._sum.amountClaimed ?? 0,
    pendingSpentAdjustmentsOldestAt: toIsoString(pendingSpentAgg._min.createdAt),
    pendingRedemptionsCount: pendingRedemptionsAgg._count,
    pendingRedemptionsOldestAt: toIsoString(pendingRedemptionsAgg._min.createdAt),
    pendingApplicationsCount: pendingApplicationsAgg._count,
    pendingApplicationsOldestAt: toIsoString(pendingApplicationsAgg._min.createdAt),
    newApplicationsThisWeekCount,
    failedAccountDeletionsCount,
    webhookFailuresCount,
    cronFailures24hCount,
    generatedAt: now.toISOString(),
    trendDays,
    userTrendValues: countByDay(userTrendRows),
    messageTrendValues: countByDay(messageTrendRows),
    spentTrendValues: countByDay(spentTrendRows),
    redemptionTrendValues: countByDay(redemptionTrendRows),
    membershipCounts: membershipCounts.map((row) => ({
      key: row.membershipLevel,
      count: row._count._all,
    })),
    applicationStatusCounts: applicationStatusCounts.map((row) => ({
      key: row.status,
      count: row._count._all,
    })),
    redemptionStatusCounts: redemptionStatusCounts.map((row) => ({
      key: row.status,
      count: row._count._all,
    })),
    spentStatusCounts: spentStatusCounts.map((row) => ({
      key: row.status,
      count: row._count._all,
    })),
    unreadMessagesCountForChart:
      messageReadCounts.find((row) => row.read === false)?._count._all ?? 0,
    readMessagesCountForChart: messageReadCounts.find((row) => row.read === true)?._count._all ?? 0,
    activityStart,
    activityEnd,
    activityDays,
  };
}

/** 仅缓存聚合计数（不含留言内容等 PII） */
const getCachedCounts = unstable_cache(
  async (_: string) => collectAdminStatsSnapshot(),
  ["admin-stats-counts-v8"],
  { revalidate: STATS_REVALIDATE, tags: [...STATS_CACHE_TAGS] }
);

/** 最近留言含姓名/内容，只有 messages:read 才查询并返回 */
const getCachedRecentMessages = unstable_cache(
  async (_: string) => {
    return prisma.contactMessage.findMany({
      take: 5,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        phone: true,
        content: true,
        read: true,
        createdAt: true,
      },
    });
  },
  ["admin-stats-recent-messages-v2"],
  { revalidate: STATS_REVALIDATE, tags: [...STATS_CACHE_TAGS] }
);

/**
 * 获取当前管理员可见的仪表盘统计数据。
 * 无权限的域不会返回（留言内容仅在 messages:read 时查询）。
 */
export async function getAdminStats(admin: AdminUser): Promise<AdminStatsData> {
  const dateKey = getUtc8DateKey();
  const canReadMessages = hasAdminPermission(admin, "messages:read");

  const canReviewApprovals = hasAdminPermission(admin, "approvals:review");
  const canRequestApprovals = hasAdminPermission(admin, "approvals:request");

  const [counts, recentMessages, pendingApprovals, pendingApprovalsExpiringSoon] =
    await Promise.all([
      getCachedCounts(dateKey),
      canReadMessages ? getCachedRecentMessages(dateKey) : Promise.resolve(undefined),
      canReviewApprovals || canRequestApprovals
        ? prisma.adminApprovalRequest.count({
            where: {
              expiresAt: { gt: new Date() },
              ...(canReviewApprovals
                ? { status: "PENDING" as const }
                : {
                    requesterId: admin.id,
                    OR: [
                      { status: "PENDING" as const },
                      { status: "APPROVED" as const, executionMode: "REQUESTER" as const },
                    ],
                  }),
            },
          })
        : Promise.resolve(undefined),
      canReviewApprovals
        ? prisma.adminApprovalRequest.count({
            where: {
              status: "PENDING",
              expiresAt: {
                gt: new Date(),
                lte: new Date(Date.now() + 24 * 60 * 60 * 1000),
              },
            },
          })
        : Promise.resolve(undefined),
    ]);

  const data = buildAdminStatsData(admin, counts, recentMessages);
  if (pendingApprovals !== undefined) data.pendingApprovals = pendingApprovals;
  if (pendingApprovalsExpiringSoon !== undefined) {
    data.pendingApprovalsExpiringSoon = pendingApprovalsExpiringSoon;
  }
  return data;
}

const getCachedSsoStats = unstable_cache(
  async () => {
    const overview = await getSsoOverview();
    return {
      activeClients: overview.activeClients,
      activeSessions: overview.activeSessions,
      todayEvents: overview.events.today,
      successRate: overview.successRate,
    };
  },
  ["admin-dashboard-sso-stats"],
  { revalidate: STATS_REVALIDATE, tags: ["admin-sso-stats"] }
);

/** 获取管理员仪表盘 SSO 统计数据 */
export async function getSsoStats(): Promise<SsoStatsData> {
  return getCachedSsoStats();
}
