/**
 * 仪表盘统计数据的权限映射（纯函数，便于单测）。
 *
 * 口径说明：站内没有订单/支付，产品均为站外购买链接。
 * 这里的“消费补录”仅代表用户站外消费申报/同步，用于会员等级与积分，不代表站内营收。
 */
import { hasAdminPermission, type AdminPermission } from "./admin-permissions";
import { getStatusLabel } from "./admin-status";
import type { AdminUser } from "@/types/auth";

export interface AdminTrend {
  days: string[];
  values: number[];
}

export type AdminDistributionTone =
  "slate" | "sky" | "amber" | "violet" | "teal" | "emerald" | "rose";

export interface AdminDistributionItem {
  key: string;
  label: string;
  count: number;
  href?: string;
  tone?: AdminDistributionTone;
}

export interface AdminDistribution {
  key: string;
  title: string;
  description?: string;
  total: number;
  items: AdminDistributionItem[];
}

export type AdminActivityMetricKey = "users" | "actions" | "messages";

export interface AdminActivityDay {
  date: string;
  users?: number;
  actions?: number;
  messages?: number;
}

export interface AdminActivityMetric {
  key: AdminActivityMetricKey;
  label: string;
  total: number;
}

export interface AdminActivity {
  start: string;
  end: string;
  days: AdminActivityDay[];
  metrics: AdminActivityMetric[];
}

export interface AdminCountRow {
  key: string;
  count: number;
}

export interface AdminStatsData {
  /** 统计快照生成时间（缓存时间） */
  generatedAt?: string;
  /** 权限过滤后的分布图数据，按运营优先级排序 */
  distributions?: AdminDistribution[];
  /** 近 365 天活动日历（仅包含有权查看的指标） */
  activity?: AdminActivity;
  userTrend?: AdminTrend;
  messageTrend?: AdminTrend;
  spentTrend?: AdminTrend;
  redemptionTrend?: AdminTrend;
  pendingApprovalsExpiringSoon?: number;
  products?: number;
  categories?: number;
  /** 草稿产品数（products:read） */
  draftProducts?: number;
  totalUsers?: number;
  /** 今日新增用户（users:read） */
  newUsersToday?: number;
  totalMessages?: number;
  /** 今日新增留言（messages:read） */
  messagesToday?: number;
  unreadMessages?: number;
  /** 最早一条未读留言时间，用于待办时效（messages:read） */
  unreadMessagesOldestAt?: string;
  recentMessages?: {
    id: string;
    name: string;
    phone: string;
    content: string;
    read: boolean;
    createdAt: string;
  }[];
  /** 待审核消费补录数（spent:read） */
  pendingSpentAdjustments?: number;
  /** 待审核消费补录申报金额（spent:read，元） */
  pendingSpentAmount?: number;
  /** 最早一条待审核消费补录时间（spent:read） */
  pendingSpentAdjustmentsOldestAt?: string;
  /** 待履约积分兑换数（redemptions:read） */
  pendingRedemptions?: number;
  /** 最早一条待履约兑换时间（redemptions:read） */
  pendingRedemptionsOldestAt?: string;
  /** 待处理简历数（applications:read） */
  pendingApplications?: number;
  /** 最早一条待处理简历时间（applications:read） */
  pendingApplicationsOldestAt?: string;
  /** 售后处理中的兑换数（redemptions:after-sales） */
  pendingAfterSales?: number;
  /** 最早一条售后申请时间（redemptions:after-sales） */
  pendingAfterSalesOldestAt?: string;
  /** BA 举报待处理数（ba:complaints:*，由 BA 服务返回） */
  pendingBaComplaints?: number;
  /** 注销失败人工队列数（users:read + users:security:write，与告警入口/页面权限一致） */
  failedAccountDeletions?: number;
  /** 事务通知死信与长期积压（notifications:read） */
  notificationFailures?: number;
  /** Webhook 失败队列条数（webhooks:read） */
  webhookFailures?: number;
  /** 近 24 小时定时任务失败次数（cron:read） */
  cronFailures24h?: number;
  /** 邮件发送失败或部分送达数（email:read） */
  emailSendFailures?: number;
  /** 已启用邮箱账号的同步异常数（email:read） */
  emailSyncFailures?: number;
  /** 待审批/待执行数量（approvals:review 或 approvals:request） */
  pendingApprovals?: number;
}

/** 内部聚合快照（不含权限裁剪） */
export interface AdminStatsSnapshot {
  productsCount: number;
  categoriesCount: number;
  draftProductsCount: number;
  totalUsersCount: number;
  newUsersTodayCount: number;
  totalMessagesCount: number;
  messagesTodayCount: number;
  unreadMessagesCount: number;
  unreadMessagesOldestAt?: string;
  pendingSpentAdjustmentsCount: number;
  pendingSpentAmount: number;
  pendingSpentAdjustmentsOldestAt?: string;
  pendingRedemptionsCount: number;
  pendingRedemptionsOldestAt?: string;
  pendingApplicationsCount: number;
  pendingApplicationsOldestAt?: string;
  pendingAfterSalesCount: number;
  pendingAfterSalesOldestAt?: string;
  failedAccountDeletionsCount: number;
  webhookFailuresCount: number;
  cronFailures24hCount: number;
  generatedAt: string;
  trendDays: string[];
  userTrendValues: number[];
  messageTrendValues: number[];
  spentTrendValues: number[];
  redemptionTrendValues: number[];
  membershipCounts: AdminCountRow[];
  redemptionStatusCounts: AdminCountRow[];
  spentStatusCounts: AdminCountRow[];
  activityStart: string;
  activityEnd: string;
  activityDays: AdminActivityDay[];
}

/** 基础统计（不含分布与活动日历） */
export type AdminBaseSnapshot = Omit<
  AdminStatsSnapshot,
  | "membershipCounts"
  | "redemptionStatusCounts"
  | "spentStatusCounts"
  | "activityStart"
  | "activityEnd"
  | "activityDays"
>;

/** 分布图统计 */
export type AdminInsightsSnapshot = Pick<
  AdminStatsSnapshot,
  "membershipCounts" | "redemptionStatusCounts" | "spentStatusCounts"
>;

/** 365 天活动日历统计 */
export type AdminActivitySnapshot = Pick<
  AdminStatsSnapshot,
  "activityStart" | "activityEnd" | "activityDays"
>;

const EMPTY_INSIGHTS: AdminInsightsSnapshot = {
  membershipCounts: [],
  redemptionStatusCounts: [],
  spentStatusCounts: [],
};

const EMPTY_ACTIVITY: AdminActivitySnapshot = {
  activityStart: "",
  activityEnd: "",
  activityDays: [],
};

const EMPTY_BASE: AdminBaseSnapshot = {
  productsCount: 0,
  categoriesCount: 0,
  draftProductsCount: 0,
  totalUsersCount: 0,
  newUsersTodayCount: 0,
  totalMessagesCount: 0,
  messagesTodayCount: 0,
  unreadMessagesCount: 0,
  pendingSpentAdjustmentsCount: 0,
  pendingSpentAmount: 0,
  pendingRedemptionsCount: 0,
  pendingApplicationsCount: 0,
  pendingAfterSalesCount: 0,
  failedAccountDeletionsCount: 0,
  webhookFailuresCount: 0,
  cronFailures24hCount: 0,
  generatedAt: "",
  trendDays: [],
  userTrendValues: [],
  messageTrendValues: [],
  spentTrendValues: [],
  redemptionTrendValues: [],
};

export interface RecentMessageRecord {
  id: string;
  name: string;
  phone: string;
  content: string;
  read: boolean;
  createdAt: Date;
}

const maskPhone = (phone: string) => phone.replace(/(\d{3})\d{4}(\d{4})/, "$1****$2");

/**
 * 按权限裁剪统计字段。
 * 抽成纯函数便于测试，避免新增字段时漏加权限判断。
 */
export function buildAdminStatsData(
  admin: AdminUser,
  counts: AdminStatsSnapshot,
  recentMessages?: RecentMessageRecord[]
): AdminStatsData {
  const can = (permission: AdminPermission) => hasAdminPermission(admin, permission);
  const data: AdminStatsData = { generatedAt: counts.generatedAt };
  const trend = (values: number[]): AdminTrend => ({ days: counts.trendDays, values });

  if (can("users:read")) {
    data.totalUsers = counts.totalUsersCount;
    data.newUsersToday = counts.newUsersTodayCount;
    data.userTrend = trend(counts.userTrendValues);
  }
  // 注销失败属于需要人工干预的安全告警；与告警入口/注销队列页面一致，
  // 需要 read + security:write 才展示，避免出现点进去 403 的深链。
  if (can("users:read") && can("users:security:write")) {
    data.failedAccountDeletions = counts.failedAccountDeletionsCount;
  }
  if (can("products:read")) {
    data.products = counts.productsCount;
    data.draftProducts = counts.draftProductsCount;
  }
  if (can("categories:read")) data.categories = counts.categoriesCount;
  if (can("spent:read")) {
    data.pendingSpentAdjustments = counts.pendingSpentAdjustmentsCount;
    data.pendingSpentAmount = counts.pendingSpentAmount;
    data.pendingSpentAdjustmentsOldestAt = counts.pendingSpentAdjustmentsOldestAt;
    data.spentTrend = trend(counts.spentTrendValues);
  }
  if (can("redemptions:read")) {
    data.pendingRedemptions = counts.pendingRedemptionsCount;
    data.pendingRedemptionsOldestAt = counts.pendingRedemptionsOldestAt;
    data.redemptionTrend = trend(counts.redemptionTrendValues);
  }
  if (can("applications:read")) {
    data.pendingApplications = counts.pendingApplicationsCount;
    data.pendingApplicationsOldestAt = counts.pendingApplicationsOldestAt;
  }
  if (can("redemptions:after-sales")) {
    data.pendingAfterSales = counts.pendingAfterSalesCount;
    data.pendingAfterSalesOldestAt = counts.pendingAfterSalesOldestAt;
  }
  if (can("webhooks:read")) data.webhookFailures = counts.webhookFailuresCount;
  if (can("cron:read")) data.cronFailures24h = counts.cronFailures24hCount;

  if (can("messages:read")) {
    data.totalMessages = counts.totalMessagesCount;
    data.messagesToday = counts.messagesTodayCount;
    data.unreadMessages = counts.unreadMessagesCount;
    data.unreadMessagesOldestAt = counts.unreadMessagesOldestAt;
    data.messageTrend = trend(counts.messageTrendValues);
    data.recentMessages = (recentMessages ?? []).map((msg) => ({
      ...msg,
      phone: maskPhone(msg.phone),
      createdAt: new Date(msg.createdAt).toISOString(),
    }));
  }

  const distributions: AdminDistribution[] = [];
  const distribution = (
    key: string,
    title: string,
    description: string,
    rows: AdminCountRow[],
    item: (row: AdminCountRow) => Omit<AdminDistributionItem, "count"> | null
  ): AdminDistribution => {
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const items: AdminDistributionItem[] = [];
    for (const row of rows) {
      if (row.count <= 0) continue;
      const meta = item(row);
      if (!meta) continue;
      items.push({ ...meta, count: row.count });
    }
    return { key, title, description, total, items };
  };

  if (can("users:read")) {
    const order = ["REGULAR", "SILVER", "GOLD", "DIAMOND"];
    const rows = order.map((key) => ({
      key,
      count: counts.membershipCounts.find((row) => row.key === key)?.count ?? 0,
    }));
    const tones: Record<string, AdminDistributionTone> = {
      REGULAR: "slate",
      SILVER: "sky",
      GOLD: "amber",
      DIAMOND: "violet",
    };
    distributions.push(
      distribution(
        "membership",
        "会员等级分布",
        "按累计净消费划分，点击柱条查看对应会员。",
        rows,
        (row) => ({
          key: row.key,
          label: getStatusLabel("membershipLevel", row.key),
          href: `/admin/users?level=${encodeURIComponent(row.key)}`,
          tone: tones[row.key] ?? "slate",
        })
      )
    );
  }

  if (can("redemptions:read")) {
    const order = [
      "PENDING",
      "FULFILLED",
      "COMPLETED",
      "AFTER_SALES_REQUESTED",
      "AFTER_SALES_APPROVED",
      "AFTER_SALES_REJECTED",
      "RETURNING",
      "RETURNED",
      "REFUNDED",
      "AFTER_SALES_CLOSED",
      "CANCELLED",
    ];
    const tones: Record<string, AdminDistributionTone> = {
      PENDING: "amber",
      FULFILLED: "emerald",
      COMPLETED: "teal",
      AFTER_SALES_REQUESTED: "rose",
      AFTER_SALES_APPROVED: "sky",
      AFTER_SALES_REJECTED: "rose",
      RETURNING: "violet",
      RETURNED: "violet",
      REFUNDED: "teal",
      AFTER_SALES_CLOSED: "slate",
      CANCELLED: "slate",
    };
    const afterSales = new Set([
      "AFTER_SALES_REQUESTED",
      "AFTER_SALES_APPROVED",
      "AFTER_SALES_REJECTED",
      "RETURNING",
      "RETURNED",
      "REFUNDED",
      "AFTER_SALES_CLOSED",
    ]);
    const canViewAfterSales = can("redemptions:after-sales");
    const visibleOrder = canViewAfterSales ? order : order.filter((key) => !afterSales.has(key));
    const rows = visibleOrder.map((key) => ({
      key,
      count: counts.redemptionStatusCounts.find((row) => row.key === key)?.count ?? 0,
    }));
    distributions.push(
      distribution(
        "redemptions",
        "积分兑换分布",
        "按履约与售后状态统计，点击柱条查看对应记录。",
        rows,
        (row) => ({
          key: row.key,
          label: getStatusLabel("redemption", row.key),
          href: afterSales.has(row.key)
            ? `/admin/redemption-after-sales?status=${encodeURIComponent(row.key)}`
            : `/admin/point-gifts?view=redemptions&tab=${
                row.key === "COMPLETED" ? "ALL" : encodeURIComponent(row.key)
              }`,
          tone: tones[row.key] ?? "slate",
        })
      )
    );
  }

  if (can("spent:read")) {
    const order = ["PENDING", "APPROVED", "REJECTED"];
    const tones: Record<string, AdminDistributionTone> = {
      PENDING: "amber",
      APPROVED: "emerald",
      REJECTED: "rose",
    };
    const rows = order.map((key) => ({
      key,
      count: counts.spentStatusCounts.find((row) => row.key === key)?.count ?? 0,
    }));
    distributions.push(
      distribution(
        "spent",
        "消费申报分布",
        "按审核状态统计，点击柱条进入对应列表。",
        rows,
        (row) => ({
          key: row.key,
          label: getStatusLabel("spentApplication", row.key),
          href: `/admin/spent-adjustments?status=${encodeURIComponent(row.key)}`,
          tone: tones[row.key] ?? "slate",
        })
      )
    );
  }

  if (distributions.length > 0) data.distributions = distributions;

  const activityMetrics: AdminActivityMetric[] = [];
  if (can("users:read")) {
    activityMetrics.push({
      key: "users",
      label: "新增用户",
      total: counts.activityDays.reduce((sum, day) => sum + (day.users ?? 0), 0),
    });
  }
  if (can("audit:read")) {
    activityMetrics.push({
      key: "actions",
      label: "管理操作",
      total: counts.activityDays.reduce((sum, day) => sum + (day.actions ?? 0), 0),
    });
  }
  if (can("messages:read")) {
    activityMetrics.push({
      key: "messages",
      label: "新增留言",
      total: counts.activityDays.reduce((sum, day) => sum + (day.messages ?? 0), 0),
    });
  }
  if (activityMetrics.length > 0) {
    const allowed = new Set(activityMetrics.map((metric) => metric.key));
    data.activity = {
      start: counts.activityStart,
      end: counts.activityEnd,
      metrics: activityMetrics,
      days: counts.activityDays.map((day) => ({
        date: day.date,
        ...(allowed.has("users") ? { users: day.users ?? 0 } : {}),
        ...(allowed.has("actions") ? { actions: day.actions ?? 0 } : {}),
        ...(allowed.has("messages") ? { messages: day.messages ?? 0 } : {}),
      })),
    };
  }

  return data;
}

/** 只构建基础统计（KPI、趋势、最近留言），不含分布与活动日历 */
export function buildAdminBaseStatsData(
  admin: AdminUser,
  counts: AdminBaseSnapshot,
  recentMessages?: RecentMessageRecord[]
): Omit<AdminStatsData, "distributions" | "activity"> {
  const data = buildAdminStatsData(
    admin,
    { ...counts, ...EMPTY_INSIGHTS, ...EMPTY_ACTIVITY },
    recentMessages
  );
  delete data.distributions;
  delete data.activity;
  return data;
}

/** 只构建分布图数据 */
export function buildAdminInsightsData(
  admin: AdminUser,
  counts: AdminInsightsSnapshot
): Pick<AdminStatsData, "distributions"> {
  const data = buildAdminStatsData(admin, {
    ...EMPTY_BASE,
    ...counts,
    ...EMPTY_ACTIVITY,
  });
  return { distributions: data.distributions };
}

/** 只构建 365 天活动日历数据 */
export function buildAdminActivityData(
  admin: AdminUser,
  counts: AdminActivitySnapshot
): AdminActivity | null {
  const data = buildAdminStatsData(admin, { ...EMPTY_BASE, ...EMPTY_INSIGHTS, ...counts });
  return data.activity ?? null;
}
