import prisma from "./prisma";
import type { AdminInsightsSnapshot } from "./admin-stats-data";

/** 分布图统计快照（groupBy 聚合，不加载明细） */
export async function collectAdminInsightsSnapshot(): Promise<AdminInsightsSnapshot> {
  const [membershipCounts, redemptionStatusCounts, spentStatusCounts] = await Promise.all([
    prisma.user.groupBy({
      by: ["membershipLevel"],
      _count: { _all: true },
      where: { status: { not: "DELETED" } },
    }),
    prisma.pointRedemption.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.spentAdjustmentApplication.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);

  return {
    membershipCounts: membershipCounts.map((row) => ({
      key: row.membershipLevel,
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
  };
}
