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
  description: string;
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
  jobs?: number;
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
  /** 本周新增简历数（applications:read） */
  newApplicationsThisWeek?: number;
  /** 注销失败人工队列数（users:read，与注销队列页面权限一致） */
  failedAccountDeletions?: number;
  /** Webhook 失败队列条数（webhooks:read） */
  webhookFailures?: number;
  /** 近 24 小时定时任务失败次数（cron:read） */
  cronFailures24h?: number;
  /** 待审批/待执行数量（approvals:review 或 approvals:request） */
  pendingApprovals?: number;
}

/** 内部聚合快照（不含权限裁剪） */
export interface AdminStatsSnapshot {
  productsCount: number;
  categoriesCount: number;
  draftProductsCount: number;
  jobsCount: number;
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
  newApplicationsThisWeekCount: number;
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
  applicationStatusCounts: AdminCountRow[];
  redemptionStatusCounts: AdminCountRow[];
  spentStatusCounts: AdminCountRow[];
  unreadMessagesCountForChart: number;
  readMessagesCountForChart: number;
  activityStart: string;
  activityEnd: string;
  activityDays: AdminActivityDay[];
}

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
  // 注销失败属于需要人工干预的安全告警，仅对有安全写入权限的角色展示。
  if (can("users:security:write")) {
    data.failedAccountDeletions = counts.failedAccountDeletionsCount;
  }
  if (can("products:read")) {
    data.products = counts.productsCount;
    data.draftProducts = counts.draftProductsCount;
  }
  if (can("categories:read")) data.categories = counts.categoriesCount;
  if (can("jobs:read")) data.jobs = counts.jobsCount;
  if (can("applications:read")) {
    data.pendingApplications = counts.pendingApplicationsCount;
    data.pendingApplicationsOldestAt = counts.pendingApplicationsOldestAt;
    data.newApplicationsThisWeek = counts.newApplicationsThisWeekCount;
  }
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
    const map = new Map(rows.map((row) => [row.key, row.count]));
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const items: AdminDistributionItem[] = [];
    for (const row of rows) {
      if (row.count <= 0) continue;
      const meta = item(row);
      if (!meta) continue;
      items.push({ ...meta, count: map.get(row.key) ?? row.count });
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

  if (can("applications:read")) {
    const order = [
      "pending",
      "reviewed",
      "interview_scheduled",
      "interviewed",
      "offer",
      "hired",
      "rejected",
      "withdrawn",
    ];
    const tones: Record<string, AdminDistributionTone> = {
      pending: "amber",
      reviewed: "sky",
      interview_scheduled: "violet",
      interviewed: "teal",
      offer: "emerald",
      hired: "emerald",
      rejected: "rose",
      withdrawn: "slate",
    };
    const rows = order.map((key) => ({
      key,
      count: counts.applicationStatusCounts.find((row) => row.key === key)?.count ?? 0,
    }));
    distributions.push(
      distribution(
        "applications",
        "简历阶段分布",
        "按当前招聘阶段统计，点击柱条进入对应列表。",
        rows,
        (row) => ({
          key: row.key,
          label: getStatusLabel("application", row.key),
          href: `/admin/applications?status=${encodeURIComponent(row.key)}&view=list`,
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
    const rows = order.map((key) => ({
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

  if (can("messages:read")) {
    const rows = [
      { key: "unread", count: counts.unreadMessagesCountForChart },
      { key: "read", count: counts.readMessagesCountForChart },
    ];
    const tones: Record<string, AdminDistributionTone> = {
      unread: "amber",
      read: "emerald",
    };
    distributions.push(
      distribution(
        "messages",
        "留言阅读分布",
        "按阅读状态统计，点击柱条进入对应列表。",
        rows,
        (row) => ({
          key: row.key,
          label: row.key === "unread" ? "未读" : "已读",
          href: `/admin/messages?status=${row.key}`,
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
