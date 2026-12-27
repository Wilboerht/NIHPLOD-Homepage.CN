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
import type { AdminUser } from "@/types/auth";
import { getUtc8DateKey } from "./timezone";
import { getAdminBaPendingComplaints } from "./ba-pending-complaints";
import {
  buildAdminActivityData,
  buildAdminBaseStatsData,
  buildAdminInsightsData,
  type AdminStatsData,
  type AdminStatsSnapshot,
} from "./admin-stats-data";
import { collectAdminActivitySnapshot } from "./admin-stats-activity";
import { collectAdminBaseSnapshot } from "./admin-stats-base";
import { collectAdminInsightsSnapshot } from "./admin-stats-insights";
import { APPROVAL_EXPIRING_SOON_MS } from "./admin-approval-policy";
import { getEmailSyncAlertWhere } from "./email/sync-policy";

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

/** 组合快照：仅供冒烟脚本与兼容调用；仪表盘按域分别读取 */
export async function collectAdminStatsSnapshot(): Promise<AdminStatsSnapshot> {
  const [base, insights, activity] = await Promise.all([
    collectAdminBaseSnapshot(),
    collectAdminInsightsSnapshot(),
    collectAdminActivitySnapshot(),
  ]);
  return { ...base, ...insights, ...activity };
}

const getCachedBaseStats = unstable_cache(
  async (_: string) => collectAdminBaseSnapshot(),
  ["admin-stats-base-v11"],
  { revalidate: STATS_REVALIDATE, tags: [...STATS_CACHE_TAGS] }
);

const getCachedInsights = unstable_cache(
  async (_: string) => collectAdminInsightsSnapshot(),
  ["admin-stats-insights-v2"],
  { revalidate: STATS_REVALIDATE, tags: [...STATS_CACHE_TAGS] }
);

const getCachedActivity = unstable_cache(
  async (_: string) => collectAdminActivitySnapshot(),
  ["admin-stats-activity-v1"],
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
interface AdminApprovalCounts {
  pendingApprovals?: number;
  pendingApprovalsExpiringSoon?: number;
}

async function getApprovalCounts(admin: AdminUser): Promise<AdminApprovalCounts> {
  const canReviewApprovals = hasAdminPermission(admin, "approvals:review");
  const canRequestApprovals = hasAdminPermission(admin, "approvals:request");
  const [pendingApprovals, pendingApprovalsExpiringSoon] = await Promise.all([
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
              lte: new Date(Date.now() + APPROVAL_EXPIRING_SOON_MS),
            },
          },
        })
      : Promise.resolve(undefined),
  ]);
  return { pendingApprovals, pendingApprovalsExpiringSoon };
}

/** 基础统计（KPI、趋势、最近留言、审批数量） */
export async function getAdminBaseStats(
  admin: AdminUser
): Promise<Omit<AdminStatsData, "distributions" | "activity">> {
  const dateKey = getUtc8DateKey();
  const canReadMessages = hasAdminPermission(admin, "messages:read");
  const canReadEmail = hasAdminPermission(admin, "email:read");
  const canReadNotifications = hasAdminPermission(admin, "notifications:read");
  const emailAccountRoleScope = admin.role === "owner" ? {} : { allowedRoles: { has: admin.role } };

  const [
    base,
    recentMessages,
    approvals,
    baPendingComplaints,
    emailSyncFailures,
    notificationFailures,
    emailSendFailures,
  ] = await Promise.all([
    getCachedBaseStats(dateKey),
    canReadMessages ? getCachedRecentMessages(dateKey) : Promise.resolve(undefined),
    getApprovalCounts(admin),
    getAdminBaPendingComplaints(admin),
    // 邮件同步异常数量很小，实时查询，避免跟随 5 分钟缓存导致仪表盘告警滞后
    canReadEmail
      ? prisma.emailAccount.count({
          where: {
            AND: [getEmailSyncAlertWhere(), emailAccountRoleScope],
          },
        })
      : Promise.resolve(undefined),
    canReadNotifications
      ? Promise.all([
          prisma.notificationOutbox.count({ where: { status: "DEAD" } }),
          prisma.notificationOutbox.count({
            where: {
              status: { in: ["PENDING", "SENDING"] },
              createdAt: { lt: new Date(Date.now() - 30 * 60 * 1000) },
              nextAttemptAt: { lte: new Date() },
            },
          }),
        ]).then(([dead, stale]) => dead + stale)
      : Promise.resolve(undefined),
    canReadEmail
      ? prisma.emailSendJob.count({
          where: {
            status: { in: ["FAILED", "PARTIAL", "SENT_UNPERSISTED"] },
            account: emailAccountRoleScope,
          },
        })
      : Promise.resolve(undefined),
  ]);

  const data = buildAdminBaseStatsData(admin, base, recentMessages);
  if (approvals.pendingApprovals !== undefined) {
    data.pendingApprovals = approvals.pendingApprovals;
  }
  if (approvals.pendingApprovalsExpiringSoon !== undefined) {
    data.pendingApprovalsExpiringSoon = approvals.pendingApprovalsExpiringSoon;
  }
  if (baPendingComplaints !== undefined) {
    data.pendingBaComplaints = baPendingComplaints;
  }
  if (notificationFailures !== undefined) {
    data.notificationFailures = notificationFailures;
  }
  if (emailSendFailures !== undefined) {
    data.emailSendFailures = emailSendFailures;
  }
  if (emailSyncFailures !== undefined) {
    data.emailSyncFailures = emailSyncFailures;
  }
  return data;
}

/** 分布图数据（独立缓存，供仪表盘分区流式渲染） */
export async function getAdminInsights(
  admin: AdminUser
): Promise<Pick<AdminStatsData, "distributions">> {
  const insights = await getCachedInsights(getUtc8DateKey());
  return buildAdminInsightsData(admin, insights);
}

/** 365 天活动日历（独立缓存，最重的聚合不阻塞 KPI） */
export async function getAdminActivity(
  admin: AdminUser
): Promise<AdminStatsData["activity"] | null> {
  const activity = await getCachedActivity(getUtc8DateKey());
  return buildAdminActivityData(admin, activity);
}

/**
 * 兼容入口：一次返回所有统计域。
 * 仪表盘页面应优先使用 getAdminBaseStats / getAdminInsights / getAdminActivity 分区加载。
 */
export async function getAdminStats(admin: AdminUser): Promise<AdminStatsData> {
  const [base, insights, activity] = await Promise.all([
    getAdminBaseStats(admin),
    getAdminInsights(admin),
    getAdminActivity(admin),
  ]);
  return {
    ...base,
    ...insights,
    ...(activity ? { activity } : {}),
  };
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
