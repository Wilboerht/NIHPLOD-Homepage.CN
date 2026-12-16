/**
 * 运营告警与日报（发运营群；运营日报同时发综合管理群给管理者看报表）：
 * 兑换临期/自动取消、待办积压、礼品库存、消费补录冲突、运营日报。
 *
 * 所有发送尽力而为，失败只记录日志，不阻断业务。
 */
import { prisma } from "./prisma";
import { apiConsole } from "./logger";
import { maskPhone } from "./mask-phone";
import { notifyWithCooldown } from "./alert-notify";
import { escapeWecomInline } from "./wecom";
import { getUtc8DayRange } from "./audit-integrity";
import { APPROVAL_EXPIRING_SOON_MS } from "./admin-approval-policy";
import { SITE_URL } from "./site-url";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "./advisor-support";
import type { SpentOrderConflictResult } from "./spent-order-conflicts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function nowText(now = new Date()): string {
  return now.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function dayText(date: Date): string {
  return date.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function formatAge(date: Date | null | undefined, now: Date): string {
  if (!date) return "-";
  const minutes = Math.floor(Math.max(0, now.getTime() - date.getTime()) / MINUTE);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

function pendingDays(): number {
  const rawValue = process.env.POINT_REDEMPTION_PENDING_DAYS;
  if (rawValue === undefined || rawValue === null || rawValue === "") return 30;
  const raw = Number(rawValue);
  return Number.isFinite(raw) && raw >= 0 ? raw : 30;
}

function lowStockThreshold(): number {
  const rawValue = process.env.POINT_GIFT_LOW_STOCK_THRESHOLD;
  if (rawValue === undefined || rawValue === null || rawValue === "") return 2;
  const raw = Number(rawValue);
  return Number.isFinite(raw) ? Math.max(0, raw) : 2;
}

function timeText(date: Date): string {
  return date.toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

interface OpsDigestRange {
  day: string;
  fromAt: Date;
  toAt: Date;
  fullDay: boolean;
}

/**
 * 日报统计区间：
 * - 正常 23:55 运行：统计当日 00:00 至当前时刻；
 * - 因 cron/DB 延迟跨过 00:00（UTC+8 0 点档）：自动回退为前一天全天，
 *   避免"次日 0 点统计出接近全 0 的报表"并丢失前一日日报。
 */
function resolveOpsDigestRange(now: Date): OpsDigestRange {
  const shifted = new Date(now.getTime() + 8 * HOUR);
  if (shifted.getUTCHours() === 0) {
    const previousDay = getUtc8DayRange(new Date(now.getTime() - DAY));
    return {
      day: previousDay.day,
      fromAt: previousDay.fromAt,
      toAt: previousDay.toAt,
      fullDay: true,
    };
  }
  const today = getUtc8DayRange(now);
  return { day: today.day, fromAt: today.fromAt, toAt: now, fullDay: false };
}

/** 兑换待履约临期提醒（T-7 / T-1，窗口天然只命中一次） */
export async function sendRedemptionExpiryReminders(now = new Date()): Promise<void> {
  const days = pendingDays();
  if (days <= 0) return;

  for (const daysLeft of [7, 1]) {
    if (daysLeft > days) continue;

    const end = new Date(now.getTime() - days * DAY + daysLeft * DAY);
    const start = new Date(end.getTime() - DAY);
    const where = { status: "PENDING" as const, createdAt: { gte: start, lt: end } };

    const [items, total] = await Promise.all([
      prisma.pointRedemption.findMany({
        where,
        orderBy: { createdAt: "asc" },
        take: 20,
        select: {
          id: true,
          productName: true,
          points: true,
          createdAt: true,
          user: { select: { nickname: true, phone: true } },
        },
      }),
      prisma.pointRedemption.count({ where }),
    ]);
    if (items.length === 0) continue;

    const dayKey = start.toISOString().slice(0, 10);
    notifyWithCooldown({
      eventKey: "redemption.expiry_reminder",
      ruleKey: `redemption-expiry:${daysLeft}:${dayKey}`,
      count: total,
      cooldownMs: 12 * HOUR,
      type: "ops",
      title: `兑换待履约临期提醒（T-${daysLeft}）`,
      lines: [
        `- 待处理：${total} 笔`,
        `- 自动取消时间：${dayText(new Date(start.getTime() + days * DAY))} 起`,
        `- 检查时间：${nowText(now)}`,
        "",
        ...items.map((item) => {
          const user = escapeWecomInline(item.user.nickname || maskPhone(item.user.phone));
          return `- ${user} · ${escapeWecomInline(item.productName)} · ${item.points} 积分 · 申请于 ${dayText(item.createdAt)}`;
        }),
        total > items.length ? `- 其余 ${total - items.length} 笔省略` : "",
      ].filter(Boolean),
    });
  }
}

/** 兑换超时自动取消结果 */
export function notifyRedemptionAutoCancelled(result: {
  scanned: number;
  cancelled: number;
  skipped: number;
  failed: number;
  refundedPoints: number;
}): void {
  if (result.scanned === 0) return;
  const dayKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  notifyWithCooldown({
    eventKey: "redemption.auto_cancelled",
    ruleKey: `redemption-auto-cancel:${dayKey}`,
    count: result.cancelled,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: "兑换超时自动取消",
    lines: [
      `- 扫描：${result.scanned} 笔`,
      `- 已取消：${result.cancelled} 笔`,
      `- 退还积分：${result.refundedPoints}`,
      `- 跳过：${result.skipped} 笔`,
      `- 失败：${result.failed} 笔`,
      `- 时间：${nowText()}`,
    ],
  });
}

/** 消费补录超时导入批次 */
export function notifyStaleSpentImportBatches(count: number): void {
  if (count <= 0) return;
  notifyWithCooldown({
    eventKey: "spent.import_stale",
    ruleKey: "spent-import-stale",
    count,
    cooldownMs: HOUR,
    type: "ops",
    title: "消费补录导入批次超时",
    lines: [
      `- 已标记失败：${count} 个批次`,
      `- 时间：${nowText()}`,
      "- 请前往「消费审核」检查并重新导入",
    ],
  });
}

/** 消费订单跨来源冲突 */
export function notifySpentOrderConflicts(result: SpentOrderConflictResult): void {
  if (result.count <= 0) return;
  const dayKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  notifyWithCooldown({
    eventKey: "spent.order_conflicts",
    ruleKey: `spent-order-conflicts:${dayKey}`,
    count: result.count,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: "消费订单跨来源冲突",
    lines: [
      `- 发现：${result.count} 个订单号${result.truncated ? "（已截断）" : ""}`,
      `- 扫描范围：最近 ${result.since}`,
      "",
      ...result.items
        .slice(0, 10)
        .map(
          (item) =>
            `- ${escapeWecomInline(item.orderNo)} · ${escapeWecomInline(item.sources.join(" + "))}`
        ),
      result.count > 10 ? `- 其余 ${result.count - 10} 个省略` : "",
      "- 请人工核对并处理重复入账",
    ].filter(Boolean),
  });
}

/**
 * 兑换售后待办老化告警：待审核 >3 天、待寄回 >3 天、退货在途 >7 天、待退款 >2 天。
 * 同一告警 12 小时内只发一次。
 */
export async function sendAfterSalesAgingAlert(now = new Date()): Promise<void> {
  const threeDaysAgo = new Date(now.getTime() - 3 * DAY);
  const sevenDaysAgo = new Date(now.getTime() - 7 * DAY);
  const twoDaysAgo = new Date(now.getTime() - 2 * DAY);

  const [requested, approved, returning, returned] = await Promise.all([
    prisma.pointRedemption.findMany({
      where: { status: "AFTER_SALES_REQUESTED", afterSalesRequestedAt: { lt: threeDaysAgo } },
      orderBy: { afterSalesRequestedAt: "asc" },
      take: 5,
      select: {
        id: true,
        productName: true,
        points: true,
        afterSalesRequestedAt: true,
        user: { select: { nickname: true, phone: true } },
      },
    }),
    prisma.pointRedemption.findMany({
      where: { status: "AFTER_SALES_APPROVED", afterSalesApprovedAt: { lt: threeDaysAgo } },
      orderBy: { afterSalesApprovedAt: "asc" },
      take: 5,
      select: {
        id: true,
        productName: true,
        points: true,
        afterSalesApprovedAt: true,
        user: { select: { nickname: true, phone: true } },
      },
    }),
    prisma.pointRedemption.findMany({
      where: { status: "RETURNING", returnShippedAt: { lt: sevenDaysAgo } },
      orderBy: { returnShippedAt: "asc" },
      take: 5,
      select: {
        id: true,
        productName: true,
        points: true,
        returnShippedAt: true,
        returnWaybillNo: true,
        user: { select: { nickname: true, phone: true } },
      },
    }),
    prisma.pointRedemption.findMany({
      where: { status: "RETURNED", returnReceivedAt: { lt: twoDaysAgo } },
      orderBy: { returnReceivedAt: "asc" },
      take: 5,
      select: {
        id: true,
        productName: true,
        points: true,
        returnReceivedAt: true,
        user: { select: { nickname: true, phone: true } },
      },
    }),
  ]);

  const [requestedCount, approvedCount, returningCount, returnedCount] = await Promise.all([
    prisma.pointRedemption.count({
      where: { status: "AFTER_SALES_REQUESTED", afterSalesRequestedAt: { lt: threeDaysAgo } },
    }),
    prisma.pointRedemption.count({
      where: { status: "AFTER_SALES_APPROVED", afterSalesApprovedAt: { lt: threeDaysAgo } },
    }),
    prisma.pointRedemption.count({
      where: { status: "RETURNING", returnShippedAt: { lt: sevenDaysAgo } },
    }),
    prisma.pointRedemption.count({
      where: { status: "RETURNED", returnReceivedAt: { lt: twoDaysAgo } },
    }),
  ]);

  const total = requestedCount + approvedCount + returningCount + returnedCount;
  if (total === 0) return;

  const sampleLine = (
    item: {
      productName: string;
      points: number;
      user: { nickname: string | null; phone: string };
    },
    at: Date | null
  ): string => {
    const user = escapeWecomInline(item.user.nickname || maskPhone(item.user.phone));
    return `- ${user} · ${escapeWecomInline(item.productName)} · ${item.points} 积分 · 已等待 ${formatAge(at, now)}`;
  };

  notifyWithCooldown({
    eventKey: "redemption.after_sales_aging",
    ruleKey: "redemption-after-sales-aging",
    count: total,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: "兑换售后待办超时",
    lines: [
      `- 待审核 >3 天：${requestedCount} 笔`,
      `- 待寄回 >3 天：${approvedCount} 笔`,
      `- 退货在途 >7 天：${returningCount} 笔`,
      `- 待退款 >2 天：${returnedCount} 笔`,
      `- 时间：${nowText(now)}`,
      "",
      ...requested.slice(0, 2).map((item) => sampleLine(item, item.afterSalesRequestedAt)),
      ...approved.slice(0, 2).map((item) => sampleLine(item, item.afterSalesApprovedAt)),
      ...returning.slice(0, 2).map((item) => sampleLine(item, item.returnShippedAt)),
      ...returned.slice(0, 2).map((item) => sampleLine(item, item.returnReceivedAt)),
      "- 请前往「兑换售后」处理",
    ],
  });
}

/** 礼品库存预警：单独告警，不混入运营日报；同一状态 12 小时内只提醒一次 */
export async function sendGiftLowStockAlert(now = new Date()): Promise<void> {
  const threshold = lowStockThreshold();
  const products = await prisma.product.findMany({
    where: {
      pointRedeemable: true,
      published: true,
      category: { visible: true },
      redeemStock: { not: null, lte: threshold },
    },
    orderBy: { redeemStock: "asc" },
    take: 20,
    select: { name: true, redeemStock: true },
  });

  if (products.length === 0) return;

  notifyWithCooldown({
    eventKey: "gift.low_stock",
    ruleKey: "gift-low-stock",
    count: products.length,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: `礼品库存预警（≤${threshold}）`,
    lines: [
      `- 触发时间：${nowText(now)}`,
      ...products.map((product) => `- ${product.name}：剩余 ${product.redeemStock ?? 0}`),
      products.length >= 20 ? "- 仅显示前 20 个，请前往「积分礼品」查看全部" : "",
      "- 请及时补充库存或调整可兑状态",
    ].filter(Boolean),
  });
}

/**
 * 运营日报：
 * - 综合管理群：关键业务/资金指标、待办与风险、超时积压；
 * - 运营群：完整明细（今日新增、资金、待处理、积压）。
 * cron 每天 23:55 发送；若因延迟跨过 00:00，自动回退为统计前一天全天。
 * 礼品库存单独预警，不混入日报。
 */
export async function sendOpsDailyDigest(now = new Date()): Promise<void> {
  const range = resolveOpsDigestRange(now);
  const previous = getUtc8DayRange(new Date(range.fromAt.getTime() - DAY));
  const cutoffLabel = range.fullDay ? "全天" : `截至 ${timeText(now)}`;
  const periodLabel = range.fullDay ? "当日" : "今日";

  const dayAgo = new Date(now.getTime() - DAY);
  const twoDaysAgo = new Date(now.getTime() - 2 * DAY);
  const threeDaysAgo = new Date(now.getTime() - 3 * DAY);
  const stockThreshold = lowStockThreshold();
  const expiringHours = Math.round(APPROVAL_EXPIRING_SOON_MS / HOUR);

  const inRange = (gte: Date, lt: Date) => ({ gte, lt });
  const [
    messagesToday,
    messagesPrev,
    applicationsToday,
    applicationsPrev,
    spentToday,
    spentPrev,
    redemptionsToday,
    redemptionsPrev,
    usersToday,
    usersPrev,
    supportRepliesToday,
    supportRepliesPrev,
    supportPendingAgg,
    supportActiveUnreadAgg,
    unreadAgg,
    applicationsPendingAgg,
    spentPendingAgg,
    redemptionsPendingAgg,
    approvedSpentToday,
    approvedSpentPrev,
    fulfilledToday,
    fulfilledPrev,
    refundedToday,
    refundedPrev,
    agedMessages,
    agedApplications,
    agedSpent,
    agedRedemptions,
    approvalsPending,
    approvalsExpiring,
    lowStockCount,
  ] = await Promise.all([
    prisma.contactMessage.count({ where: { createdAt: inRange(range.fromAt, range.toAt) } }),
    prisma.contactMessage.count({
      where: { createdAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.jobApplication.count({ where: { createdAt: inRange(range.fromAt, range.toAt) } }),
    prisma.jobApplication.count({
      where: { createdAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.spentAdjustmentApplication.count({
      where: { createdAt: inRange(range.fromAt, range.toAt) },
    }),
    prisma.spentAdjustmentApplication.count({
      where: { createdAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.pointRedemption.count({ where: { createdAt: inRange(range.fromAt, range.toAt) } }),
    prisma.pointRedemption.count({
      where: { createdAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.user.count({ where: { createdAt: inRange(range.fromAt, range.toAt) } }),
    prisma.user.count({ where: { createdAt: inRange(previous.fromAt, previous.toAt) } }),
    prisma.supportMessage.count({
      where: {
        senderType: "ADMIN",
        conversation: { channel: ADVISOR_CHANNEL },
        createdAt: inRange(range.fromAt, range.toAt),
      },
    }),
    prisma.supportMessage.count({
      where: {
        senderType: "ADMIN",
        conversation: { channel: ADVISOR_CHANNEL },
        createdAt: inRange(previous.fromAt, previous.toAt),
      },
    }),
    prisma.supportConversation.aggregate({
      _count: true,
      _min: { handoffRequestedAt: true },
      where: {
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.HUMAN_REQUESTED,
      },
    }),
    prisma.supportConversation.aggregate({
      _count: true,
      _min: { lastUserMessageAt: true },
      where: {
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.HUMAN_ACTIVE,
        adminUnreadCount: { gt: 0 },
      },
    }),
    prisma.contactMessage.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { read: false },
    }),
    prisma.jobApplication.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { status: "pending" },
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
    prisma.spentAdjustmentApplication.aggregate({
      _count: true,
      _sum: { reviewAmount: true },
      where: { status: "APPROVED", reviewedAt: inRange(range.fromAt, range.toAt) },
    }),
    prisma.spentAdjustmentApplication.aggregate({
      _count: true,
      _sum: { reviewAmount: true },
      where: { status: "APPROVED", reviewedAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.pointRedemption.aggregate({
      _count: true,
      _sum: { points: true },
      where: { fulfilledAt: inRange(range.fromAt, range.toAt) },
    }),
    prisma.pointRedemption.aggregate({
      _count: true,
      _sum: { points: true },
      where: { fulfilledAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.pointRedemption.aggregate({
      _count: true,
      _sum: { refundedPoints: true },
      where: { refundedAt: inRange(range.fromAt, range.toAt) },
    }),
    prisma.pointRedemption.aggregate({
      _count: true,
      _sum: { refundedPoints: true },
      where: { refundedAt: inRange(previous.fromAt, previous.toAt) },
    }),
    prisma.contactMessage.count({ where: { read: false, createdAt: { lt: dayAgo } } }),
    prisma.jobApplication.count({ where: { status: "pending", createdAt: { lt: threeDaysAgo } } }),
    prisma.spentAdjustmentApplication.count({
      where: { status: "PENDING", createdAt: { lt: dayAgo } },
    }),
    prisma.pointRedemption.count({
      where: { status: "PENDING", createdAt: { lt: twoDaysAgo } },
    }),
    prisma.adminApprovalRequest.count({ where: { status: "PENDING" } }),
    prisma.adminApprovalRequest.count({
      where: {
        status: "PENDING",
        expiresAt: {
          gt: now,
          lte: new Date(now.getTime() + APPROVAL_EXPIRING_SOON_MS),
        },
      },
    }),
    prisma.product.count({
      where: {
        pointRedeemable: true,
        published: true,
        category: { visible: true },
        redeemStock: { not: null, lte: stockThreshold },
      },
    }),
  ]);

  const fmt = (value: number | null | undefined): string =>
    Number(value ?? 0).toLocaleString("zh-CN");
  const money = (value: number | null | undefined): string => `¥${fmt(value)}`;
  const delta = (current: number, previousValue: number): string => {
    if (previousValue <= 0) return current > 0 ? "新增" : "持平";
    const pct = Math.round(((current - previousValue) / previousValue) * 100);
    return `${pct >= 0 ? "+" : ""}${pct}%`;
  };
  const compare = (current: number, previousValue: number): string =>
    `昨日 ${fmt(previousValue)}，${delta(current, previousValue)}`;
  const average = (total: number, count: number): string =>
    count > 0 ? `均 ¥${fmt(Math.round(total / count))}` : "均 -";

  const spentCountToday = approvedSpentToday._count;
  const spentCountPrev = approvedSpentPrev._count;
  const spentAmountToday = approvedSpentToday._sum.reviewAmount ?? 0;
  const spentAmountPrev = approvedSpentPrev._sum.reviewAmount ?? 0;
  const fulfilledCountToday = fulfilledToday._count;
  const fulfilledCountPrev = fulfilledPrev._count;
  const fulfilledPointsToday = fulfilledToday._sum.points ?? 0;
  const fulfilledPointsPrev = fulfilledPrev._sum.points ?? 0;
  const refundedCountToday = refundedToday._count;
  const refundedCountPrev = refundedPrev._count;
  const refundedPointsToday = refundedToday._sum.refundedPoints ?? 0;
  const refundedPointsPrev = refundedPrev._sum.refundedPoints ?? 0;

  const mainLines = [
    `- 统计口径：${range.day} ${cutoffLabel}`,
    "",
    `## ${periodLabel}关键数据`,
    `- 新增用户：${fmt(usersToday)}（${compare(usersToday, usersPrev)}）`,
    `- 消费补录通过：${fmt(spentCountToday)} 笔 / ${money(
      spentAmountToday
    )}（昨日 ${fmt(spentCountPrev)} 笔 / ${money(spentAmountPrev)}，金额 ${delta(
      spentAmountToday,
      spentAmountPrev
    )}，${average(spentAmountToday, spentCountToday)}）`,
    `- 兑换履约：${fmt(fulfilledCountToday)} 笔 / ${fmt(
      fulfilledPointsToday
    )} 积分（昨日 ${fmt(fulfilledCountPrev)} 笔 / ${fmt(
      fulfilledPointsPrev
    )} 积分，积分 ${delta(fulfilledPointsToday, fulfilledPointsPrev)}）`,
    `- 售后退分：${fmt(refundedCountToday)} 笔 / ${fmt(
      refundedPointsToday
    )} 积分（昨日 ${fmt(refundedCountPrev)} 笔 / ${fmt(
      refundedPointsPrev
    )} 积分，积分 ${delta(refundedPointsToday, refundedPointsPrev)}）`,
    `- 新增留言：${fmt(messagesToday)}（${compare(messagesToday, messagesPrev)}）`,
    ...(applicationsToday > 0 || applicationsPendingAgg._count > 0 || agedApplications > 0
      ? [
          `- 招聘：新增 ${fmt(applicationsToday)}（${compare(
            applicationsToday,
            applicationsPrev
          )}），待处理 ${fmt(applicationsPendingAgg._count)}，超 3 天未处理 ${fmt(agedApplications)}`,
        ]
      : []),
    `- 客服回复：${fmt(supportRepliesToday)} 条（${compare(
      supportRepliesToday,
      supportRepliesPrev
    )}）`,
    "",
    "## 待办与风险",
    `- 消费补录待审：${fmt(spentPendingAgg._count)} 笔 / 申报 ${money(
      spentPendingAgg._sum.amountClaimed
    )}（最老 ${formatAge(spentPendingAgg._min.createdAt, now)}）`,
    `- 兑换待履约：${fmt(redemptionsPendingAgg._count)} 笔（最老 ${formatAge(
      redemptionsPendingAgg._min.createdAt,
      now
    )}）`,
    `- 未读留言：${fmt(unreadAgg._count)}（最老 ${formatAge(unreadAgg._min.createdAt, now)}）`,
    `- 简历待处理：${fmt(applicationsPendingAgg._count)}（最老 ${formatAge(
      applicationsPendingAgg._min.createdAt,
      now
    )}）`,
    `- 待人工：${fmt(supportPendingAgg._count)} 个（最老 ${formatAge(
      supportPendingAgg._min.handoffRequestedAt,
      now
    )}）`,
    `- 已接待未读：${fmt(supportActiveUnreadAgg._count)} 个（最老 ${formatAge(
      supportActiveUnreadAgg._min.lastUserMessageAt,
      now
    )}）`,
    `- 审批待处理：${fmt(approvalsPending)} 笔（${expiringHours} 小时内临期 ${fmt(
      approvalsExpiring
    )}）`,
    `- 礼品低库存：${fmt(lowStockCount)} 个`,
    "",
    "## 超时积压",
    `- 留言未读 >24h：${fmt(agedMessages)}`,
    `- 简历待处理 >3d：${fmt(agedApplications)}`,
    `- 消费补录待审 >24h：${fmt(agedSpent)}`,
    `- 兑换待履约 >48h：${fmt(agedRedemptions)}`,
    "",
    `[运营看板](${SITE_URL}/admin) · [审批中心](${SITE_URL}/admin/approvals) · [客服工作台](${SITE_URL}/admin/customer-service)`,
  ];

  const opsLines = [
    `- 统计口径：${range.day} ${cutoffLabel}`,
    "",
    `## ${periodLabel}新增`,
    `- 留言：${fmt(messagesToday)}（${compare(messagesToday, messagesPrev)}）`,
    `- 简历：${fmt(applicationsToday)}（${compare(applicationsToday, applicationsPrev)}）`,
    `- 消费补录申请：${fmt(spentToday)}（${compare(spentToday, spentPrev)}）`,
    `- 兑换申请：${fmt(redemptionsToday)}（${compare(redemptionsToday, redemptionsPrev)}）`,
    `- 新增用户：${fmt(usersToday)}（${compare(usersToday, usersPrev)}）`,
    "",
    `## ${periodLabel}资金`,
    `- 消费补录通过：${fmt(spentCountToday)} 笔 / ${money(
      spentAmountToday
    )}（昨日 ${fmt(spentCountPrev)} 笔 / ${money(spentAmountPrev)}，金额 ${delta(
      spentAmountToday,
      spentAmountPrev
    )}，${average(spentAmountToday, spentCountToday)}）`,
    `- 兑换履约：${fmt(fulfilledCountToday)} 笔 / ${fmt(
      fulfilledPointsToday
    )} 积分（昨日 ${fmt(fulfilledPointsPrev)} 积分，积分 ${delta(
      fulfilledPointsToday,
      fulfilledPointsPrev
    )}）`,
    `- 售后退分：${fmt(refundedCountToday)} 笔 / ${fmt(
      refundedPointsToday
    )} 积分（昨日 ${fmt(refundedPointsPrev)} 积分，积分 ${delta(
      refundedPointsToday,
      refundedPointsPrev
    )}）`,
    "",
    `## ${periodLabel}服务`,
    `- 客服回复：${fmt(supportRepliesToday)} 条（${compare(
      supportRepliesToday,
      supportRepliesPrev
    )}）`,
    "",
    "## 待处理",
    `- 未读留言：${fmt(unreadAgg._count)}（最老 ${formatAge(unreadAgg._min.createdAt, now)}）`,
    `- 简历待处理：${fmt(applicationsPendingAgg._count)}（最老 ${formatAge(
      applicationsPendingAgg._min.createdAt,
      now
    )}）`,
    `- 消费补录待审：${fmt(spentPendingAgg._count)} 笔 / 申报 ${money(
      spentPendingAgg._sum.amountClaimed
    )}（最老 ${formatAge(spentPendingAgg._min.createdAt, now)}）`,
    `- 兑换待履约：${fmt(redemptionsPendingAgg._count)} 笔（最老 ${formatAge(
      redemptionsPendingAgg._min.createdAt,
      now
    )}）`,
    `- 待人工：${fmt(supportPendingAgg._count)} 个（最老 ${formatAge(
      supportPendingAgg._min.handoffRequestedAt,
      now
    )}）`,
    `- 已接待未读：${fmt(supportActiveUnreadAgg._count)} 个（最老 ${formatAge(
      supportActiveUnreadAgg._min.lastUserMessageAt,
      now
    )}）`,
    "",
    "## 积压与风险",
    `- 留言未读 >24h：${fmt(agedMessages)}`,
    `- 简历待处理 >3d：${fmt(agedApplications)}`,
    `- 消费补录待审 >24h：${fmt(agedSpent)}`,
    `- 兑换待履约 >48h：${fmt(agedRedemptions)}`,
    `- 审批待处理：${fmt(approvalsPending)} 笔（${expiringHours} 小时内临期 ${fmt(
      approvalsExpiring
    )}）`,
    `- 礼品低库存：${fmt(lowStockCount)} 个`,
    "",
    `[留言](${SITE_URL}/admin/messages?status=unread) · [简历](${SITE_URL}/admin/applications?status=pending) · [客服工作台](${SITE_URL}/admin/customer-service) · [消费补录](${SITE_URL}/admin/spent-adjustments?status=PENDING) · [兑换](${SITE_URL}/admin/point-gifts?status=PENDING)`,
  ];

  notifyWithCooldown({
    eventKey: "ops.daily_digest",
    ruleKey: `ops-digest:main:${range.day}`,
    count: 1,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: `运营日报（${range.day}）`,
    lines: mainLines,
    targetAllowlist: ["main"],
  });
  notifyWithCooldown({
    eventKey: "ops.daily_digest",
    ruleKey: `ops-digest:ops:${range.day}`,
    count: 1,
    cooldownMs: 12 * HOUR,
    type: "ops",
    title: `运营日报（${range.day}）`,
    lines: opsLines,
    targetAllowlist: ["ops"],
  });

  apiConsole.info(`[OpsDigest] 运营日报已生成: ${range.day}（${cutoffLabel}）`);
}
