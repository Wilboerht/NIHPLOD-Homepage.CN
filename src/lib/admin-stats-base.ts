import prisma from "./prisma";
import type { AdminBaseSnapshot } from "./admin-stats-data";
import { AFTER_SALES_QUEUE_STATUSES } from "./redemption-meta";
import { getUtc8DateKey, getUtc8DayStart } from "./timezone";

const toIsoString = (value: Date | null | undefined): string | undefined =>
  value ? value.toISOString() : undefined;

/** 基础统计快照（不含分布与 365 天活动） */
export async function collectAdminBaseSnapshot(): Promise<AdminBaseSnapshot> {
  const now = new Date();
  const dayStart = getUtc8DayStart(now);
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const [
    productsCount,
    categoriesCount,
    draftProductsCount,
    totalUsersCount,
    newUsersTodayCount,
    totalMessagesCount,
    messagesTodayCount,
    unreadMessagesAgg,
    pendingSpentAgg,
    pendingRedemptionsAgg,
    pendingApplicationsAgg,
    pendingAfterSalesAgg,
    failedAccountDeletionsCount,
    webhookFailuresCount,
    cronFailures24hCount,
  ] = await Promise.all([
    prisma.product.count(),
    prisma.category.count(),
    prisma.product.count({ where: { published: false } }),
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
    prisma.pointRedemption.aggregate({
      _count: true,
      _min: { afterSalesRequestedAt: true },
      where: { status: { in: [...AFTER_SALES_QUEUE_STATUSES] } },
    }),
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

  return {
    productsCount,
    categoriesCount,
    draftProductsCount,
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
    pendingAfterSalesCount: pendingAfterSalesAgg._count,
    pendingAfterSalesOldestAt: toIsoString(pendingAfterSalesAgg._min.afterSalesRequestedAt),
    failedAccountDeletionsCount,
    webhookFailuresCount,
    cronFailures24hCount,
    generatedAt: now.toISOString(),
    trendDays,
    userTrendValues: countByDay(userTrendRows),
    messageTrendValues: countByDay(messageTrendRows),
    spentTrendValues: countByDay(spentTrendRows),
    redemptionTrendValues: countByDay(redemptionTrendRows),
  };
}
