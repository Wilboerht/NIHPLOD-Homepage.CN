import { describe, expect, it } from "vitest";
import {
  buildAdminActivityData,
  buildAdminBaseStatsData,
  buildAdminInsightsData,
  type AdminActivitySnapshot,
  type AdminBaseSnapshot,
  type AdminInsightsSnapshot,
} from "@/lib/admin-stats-data";
import type { AdminUser } from "@/types/auth";

const admin = (role: AdminUser["role"]): AdminUser => ({
  id: "admin-1",
  email: "admin@example.com",
  name: "测试管理员",
  role,
});

const base: AdminBaseSnapshot = {
  productsCount: 10,
  categoriesCount: 4,
  draftProductsCount: 2,
  totalUsersCount: 100,
  newUsersTodayCount: 5,
  totalMessagesCount: 20,
  messagesTodayCount: 2,
  unreadMessagesCount: 4,
  pendingSpentAdjustmentsCount: 6,
  pendingSpentAmount: 1200,
  pendingRedemptionsCount: 2,
  pendingApplicationsCount: 3,
  pendingAfterSalesCount: 1,
  failedAccountDeletionsCount: 1,
  webhookFailuresCount: 7,
  cronFailures24hCount: 2,
  generatedAt: "2026-12-05T03:00:00.000Z",
  trendDays: ["2026-12-04", "2026-12-05"],
  userTrendValues: [1, 2],
  messageTrendValues: [0, 1],
  spentTrendValues: [1, 0],
  redemptionTrendValues: [0, 1],
};

const insights: AdminInsightsSnapshot = {
  membershipCounts: [{ key: "SILVER", count: 5 }],
  redemptionStatusCounts: [{ key: "PENDING", count: 1 }],
  spentStatusCounts: [{ key: "APPROVED", count: 3 }],
};

const activity: AdminActivitySnapshot = {
  activityStart: "2025-12-06",
  activityEnd: "2026-12-05",
  activityDays: [
    { date: "2026-12-04", users: 1, actions: 2, messages: 3 },
    { date: "2026-12-05", users: 2, actions: 1, messages: 0 },
  ],
};

describe("仪表盘分区数据构建", () => {
  it("基础统计不包含分布与活动日历", () => {
    const data = buildAdminBaseStatsData(admin("owner"), base);
    expect(data.totalUsers).toBe(100);
    expect(data.userTrend?.values).toEqual([1, 2]);
    expect("distributions" in data).toBe(false);
    expect("activity" in data).toBe(false);
  });

  it("分布图只构建权限内分布", () => {
    const support = buildAdminInsightsData(admin("support"), insights);
    expect(support.distributions?.map((item) => item.key)).toEqual([
      "membership",
      "redemptions",
      "spent",
    ]);

    const owner = buildAdminInsightsData(admin("owner"), insights);
    expect(owner.distributions?.map((item) => item.key)).toEqual([
      "membership",
      "redemptions",
      "spent",
    ]);
  });

  it("活动日历按权限裁剪指标", () => {
    const support = buildAdminActivityData(admin("support"), activity);
    expect(support?.metrics.map((metric) => metric.key)).toEqual(["users", "messages"]);
    expect(support?.days[0]).not.toHaveProperty("actions");

    const owner = buildAdminActivityData(admin("owner"), activity);
    expect(owner?.metrics.map((metric) => metric.key)).toEqual(["users", "actions", "messages"]);
  });
});
