/**
 * 事务性通知 Outbox。
 *
 * 业务事务内 enqueue，worker 通过 SKIP LOCKED 批量 claim，失败指数退避，
 * 达到上限进入 DEAD；配置/模板/未绑定等不可重试错误进入 SKIPPED。
 *
 * 投递语义为 at-least-once：若供应商已接收但在标记 SENT 前进程崩溃，
 * 租约回收后会再次发送。短信/微信/小程序接口没有通用幂等键，无法在此层
 * 保证 exactly-once；对重复极敏感的通知应使用供应商侧去重能力。
 */
import { randomUUID } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import type { NotificationChannel } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { advisorJson } from "@/lib/advisor-internal";
import {
  initializeNotificationDelivery,
  updateNotificationDelivery,
} from "@/lib/notification-delivery";
import {
  dispatchNotificationOutbox,
  type NotificationOutboxJob,
  type NotificationSendResult,
} from "@/lib/notification-adapters";

export interface EnqueueNotificationInput {
  idempotencyKey: string;
  channel: NotificationChannel;
  eventType: string;
  payload: Prisma.InputJsonValue;
  userId?: string | null;
  recipient?: Prisma.InputJsonValue;
  templateKey?: string | null;
  aggregateType?: string | null;
  aggregateId?: string | null;
  deliveryGroupKey?: string;
  maxAttempts?: number;
}

type Tx = Prisma.TransactionClient;

export interface EnqueueNotificationResult {
  id: string;
  /** true 表示本次新建；false 表示幂等键已存在，调用方不应重复记录/发送 */
  created: boolean;
}

/** 事务内入队；重复 idempotencyKey 返回已有记录并标记 created=false。 */
export async function enqueueNotificationWithResult(
  input: EnqueueNotificationInput,
  tx?: Tx
): Promise<EnqueueNotificationResult> {
  const client = tx ?? prisma;
  // 测试/轻量 mock 兼容；生产环境缺少模型必须 fail-fast，避免静默丢通知
  if (!client.notificationOutbox) {
    if (process.env.NODE_ENV === "test") return { id: "", created: false };
    throw new Error("NOTIFICATION_OUTBOX_UNAVAILABLE");
  }
  const projectionInput = {
    idempotencyKey: input.idempotencyKey,
    groupKey: input.deliveryGroupKey ?? input.idempotencyKey,
    channel: input.channel,
    eventType: input.eventType,
  };
  const outboxData = {
    idempotencyKey: input.idempotencyKey,
    channel: input.channel,
    eventType: input.eventType,
    userId: input.userId ?? null,
    ...(input.recipient !== undefined ? { recipient: input.recipient } : {}),
    templateKey: input.templateKey ?? null,
    payload: input.payload,
    aggregateType: input.aggregateType ?? null,
    aggregateId: input.aggregateId ?? null,
    maxAttempts: input.maxAttempts ?? 6,
  };

  const insertOutboxIfMissing = async (
    target: Tx | typeof prisma
  ): Promise<EnqueueNotificationResult> => {
    // createMany + skipDuplicates 在 PostgreSQL 走 INSERT ... ON CONFLICT DO NOTHING，
    // 不会像 create() 撞唯一键那样中止外层事务，可安全用于业务事务内入队。
    if (
      typeof target.notificationOutbox.createMany === "function" &&
      typeof target.notificationOutbox.findUnique === "function"
    ) {
      const created = await target.notificationOutbox.createMany({
        data: [outboxData],
        skipDuplicates: true,
      });
      const existing = await target.notificationOutbox.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        select: { id: true },
      });
      if (!existing) throw new Error("NOTIFICATION_OUTBOX_CREATE_FAILED");
      return { id: existing.id, created: created.count > 0 };
    }
    const row = await target.notificationOutbox.create({
      data: outboxData,
      select: { id: true },
    });
    return { id: row.id, created: true };
  };

  // 事务内只写 Outbox 主记录：任何投影语句失败都会让 PostgreSQL 事务进入 aborted，
  // 无法用 try/catch 挽救，因此事务内不写投影，等 worker 首次更新/事务提交后补写。
  if (tx) {
    return insertOutboxIfMissing(tx);
  }

  const result = await insertOutboxIfMissing(prisma);
  // 事务外初始化投影；失败已被 initialize 内部吞掉，Outbox 已提交不受影响
  await initializeNotificationDelivery(projectionInput, prisma);
  return result;
}

/** 兼容入口：返回 id；重复 idempotencyKey 返回已有记录。 */
export async function enqueueNotification(
  input: EnqueueNotificationInput,
  tx?: Tx
): Promise<string> {
  return (await enqueueNotificationWithResult(input, tx)).id;
}

interface ClaimedRow {
  id: string;
  idempotencyKey: string;
  channel: NotificationChannel;
  eventType: string;
  userId: string | null;
  recipient: unknown;
  templateKey: string | null;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

const OUTBOX_LEASE_MS = 15 * 60 * 1000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

function backoffFor(attempts: number): Date {
  const index = Math.min(Math.max(0, attempts - 1), RETRY_DELAYS_MS.length - 1);
  return new Date(Date.now() + RETRY_DELAYS_MS[index]);
}

async function claimBatch(limit: number): Promise<{ rows: ClaimedRow[]; leaseToken: string }> {
  const leaseToken = randomUUID();
  const lockedUntil = new Date(Date.now() + OUTBOX_LEASE_MS);
  const rows = await prisma.$queryRaw<ClaimedRow[]>`
    UPDATE "NotificationOutbox"
    SET "status" = 'SENDING',
        "leaseToken" = ${leaseToken},
        "lockedUntil" = ${lockedUntil},
        "attempts" = "attempts" + 1,
        "updatedAt" = NOW()
    WHERE "id" IN (
      SELECT "id"
      FROM "NotificationOutbox"
      WHERE "status" = 'PENDING'
        AND "nextAttemptAt" <= NOW()
        AND ("lockedUntil" IS NULL OR "lockedUntil" < NOW())
      ORDER BY "nextAttemptAt" ASC, "createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "idempotencyKey", "channel", "eventType", "userId", "recipient", "templateKey",
              "payload", "attempts", "maxAttempts"
  `;
  return { rows, leaseToken };
}

function terminalPiiScrub(row: ClaimedRow): Record<string, unknown> {
  // SMS 终态（DEAD/SKIPPED）同样可能携带明文手机号与安全通知正文；没有手机号也无法重试，
  // 必须立即脱敏。account_deleted 回执沿用同等策略。
  if (row.channel === "SMS" || row.eventType === "account_deleted") {
    return { recipient: Prisma.JsonNull, payload: {} };
  }
  return {};
}

/** 敏感事件：SENT 后清正文；同时使用更短的保留期 */
const SENT_PAYLOAD_SCRUB_EVENTS = new Set([
  "contact_message",
  "job_application",
  "spent_application",
  "spent_submitted",
  "spent_review_result",
  "spent_review_undo",
  "redemption_created",
  "redemption_status",
  "redemption_shipped",
  "support_advisor_reply",
  "skin_report_ready",
  "skin_retest_reminder",
  "lifecycle_day1",
  "lifecycle_day3",
  "lifecycle_day7",
  "season_change",
  // 告警/审批/BA 通知同样可能含手机号、邮箱、举报联系方式；发送成功后立即清空
  "alert_notification",
  "approval_notification",
  "ba_complaint",
  "ba_certificate",
  "email_received",
  "security_action",
  "password_changed",
  "phone_changed",
  "admin_password_reset",
  "account_deletion_reminder",
  "account_deleted",
]);

function successPiiScrub(row: ClaimedRow): Record<string, unknown> {
  // DEAD/SKIPPED 仍保留 payload 以支持管理端重试；仅 SENT 时立即脱敏 PII 副本
  if (SENT_PAYLOAD_SCRUB_EVENTS.has(row.eventType) || row.channel === "SMS") {
    return { payload: {}, recipient: Prisma.JsonNull };
  }
  return terminalPiiScrub(row);
}

function deliveryGroupKey(row: Pick<ClaimedRow, "idempotencyKey" | "channel" | "payload">): string {
  if (row.channel === "WECOM" && row.payload && typeof row.payload === "object") {
    const target = (row.payload as Record<string, unknown>).target;
    if (typeof target === "string" && row.idempotencyKey.endsWith(`:${target}`)) {
      return row.idempotencyKey.slice(0, -target.length - 1);
    }
  }
  return row.idempotencyKey;
}

async function finishSuccess(
  row: ClaimedRow,
  leaseToken: string,
  result: NotificationSendResult
): Promise<boolean> {
  const updated = await prisma.notificationOutbox.updateMany({
    where: { id: row.id, status: "SENDING", leaseToken },
    data: {
      status: "SENT",
      sentAt: new Date(),
      lastError: null,
      providerMessageId: result.providerMessageId ?? null,
      leaseToken: null,
      lockedUntil: null,
      ...successPiiScrub(row),
    },
  });
  if (updated.count === 0) {
    apiConsole.warn("[NotificationOutbox] 租约已失效，跳过成功投影更新", { id: row.id });
    return false;
  }
  await updateNotificationDelivery({
    idempotencyKey: row.idempotencyKey,
    groupKey: deliveryGroupKey(row),
    channel: row.channel,
    eventType: row.eventType,
    status: "SENT",
    lastError: null,
  });
  return true;
}

async function finishFailure(
  row: ClaimedRow,
  leaseToken: string,
  result: NotificationSendResult
): Promise<"PENDING" | "DEAD" | "SKIPPED" | null> {
  if (result.deferredUntil && result.deferredUntil.getTime() > Date.now()) {
    const deferredUpdated = await prisma.notificationOutbox.updateMany({
      where: { id: row.id, status: "SENDING", leaseToken },
      data: {
        status: "PENDING",
        attempts: { decrement: 1 },
        nextAttemptAt: result.deferredUntil,
        lastError: null,
        leaseToken: null,
        lockedUntil: null,
      },
    });
    if (deferredUpdated.count === 0) {
      apiConsole.warn("[NotificationOutbox] 租约已失效，跳过延迟投影更新", { id: row.id });
      return null;
    }
    await updateNotificationDelivery({
      idempotencyKey: row.idempotencyKey,
      groupKey: deliveryGroupKey(row),
      channel: row.channel,
      eventType: row.eventType,
      status: "PENDING",
      lastError: null,
    });
    return "PENDING";
  }

  const error = (result.error ?? "发送失败").slice(0, 2000);
  const terminalByAttempts = row.attempts >= row.maxAttempts;
  const status: "PENDING" | "DEAD" | "SKIPPED" = result.skipped
    ? "SKIPPED"
    : !result.retryable || terminalByAttempts
      ? "DEAD"
      : "PENDING";

  const updated = await prisma.notificationOutbox.updateMany({
    where: { id: row.id, status: "SENDING", leaseToken },
    data: {
      status,
      lastError: error,
      leaseToken: null,
      lockedUntil: null,
      ...(status === "PENDING"
        ? { nextAttemptAt: backoffFor(row.attempts) }
        : terminalPiiScrub(row)),
    },
  });
  if (updated.count === 0) {
    apiConsole.warn("[NotificationOutbox] 租约已失效，跳过失败投影更新", { id: row.id });
    return null;
  }
  await updateNotificationDelivery({
    idempotencyKey: row.idempotencyKey,
    groupKey: deliveryGroupKey(row),
    channel: row.channel,
    eventType: row.eventType,
    status,
    lastError: status === "PENDING" ? null : error,
  });
  return status;
}

export interface ProcessOutboxResult {
  claimed: number;
  sent: number;
  retried: number;
  deferred: number;
  dead: number;
  alertableDead: number;
  skipped: number;
  failed: number;
}

const SKIN_NOTIFICATION_TOPICS: Record<string, string> = {
  skin_report_ready: "report_ready",
  skin_retest_reminder: "retest",
  lifecycle_day1: "lifecycle_day1",
  lifecycle_day3: "lifecycle_day3",
  lifecycle_day7: "lifecycle_day7",
  season_change: "season_change",
};

/**
 * 测肤类通知偏好存储在子站（独立数据库），主站 Outbox 发送前向子站复核一次；
 * 子站不可达/响应异常时按允许发送降级，避免通知链路整体阻塞。
 */
async function isSkinNotificationEnabled(row: ClaimedRow): Promise<boolean> {
  const topic = SKIN_NOTIFICATION_TOPICS[row.eventType];
  if (!topic || !row.userId) return true;
  const data = await advisorJson<{ enabled?: unknown }>("/api/internal/notification-preference", {
    query: { userId: row.userId, topic },
    signQuery: true,
    timeoutMs: 3000,
  });
  if (typeof data?.enabled === "boolean") return data.enabled;
  apiConsole.warn("[NotificationOutbox] 通知偏好查询失败，按允许发送处理", {
    id: row.id,
    eventType: row.eventType,
  });
  return true;
}

function shouldAlertDead(row: ClaimedRow): boolean {
  // 告警通知本身（alert_notification）失败不得再触发“事务通知死信”告警，避免告警通道故障时递归放大。
  // 告警通道的失败通过告警发送状态/管理端系统告警展示，而不是继续写入业务死信告警。
  if (row.eventType === "alert_notification") return false;
  if (!row.payload || typeof row.payload !== "object" || Array.isArray(row.payload)) return true;
  return (row.payload as Record<string, unknown>).eventKey !== "outbox.dead";
}

export async function processNotificationOutbox(
  options: { limit?: number } = {}
): Promise<ProcessOutboxResult> {
  const requested = options.limit ?? 50;
  const limit = Math.min(10, Math.max(1, Number.isFinite(requested) ? requested : 10));
  // 回收发送中崩溃/超时的租约，避免 SENDING 永久卡住
  await prisma.notificationOutbox.updateMany({
    where: {
      status: "SENDING",
      OR: [{ lockedUntil: { lt: new Date() } }, { lockedUntil: null }],
    },
    data: { status: "PENDING", leaseToken: null, lockedUntil: null },
  });
  const { rows, leaseToken } = await claimBatch(limit);
  const stats: ProcessOutboxResult = {
    claimed: rows.length,
    sent: 0,
    retried: 0,
    deferred: 0,
    dead: 0,
    alertableDead: 0,
    skipped: 0,
    failed: 0,
  };

  const processRow = async (row: ClaimedRow): Promise<void> => {
    const job: NotificationOutboxJob = {
      id: row.id,
      channel: row.channel,
      eventType: row.eventType,
      userId: row.userId,
      recipient: row.recipient,
      templateKey: row.templateKey,
      payload: row.payload,
    };
    try {
      if (!(await isSkinNotificationEnabled(row))) {
        const status = await finishFailure(row, leaseToken, {
          ok: false,
          skipped: true,
          error: "用户已关闭此类通知",
        });
        if (status === "SKIPPED") stats.skipped += 1;
        return;
      }
      const result = await dispatchNotificationOutbox(job);
      if (result.ok) {
        const finalized = await finishSuccess(row, leaseToken, result);
        if (finalized) stats.sent += 1;
      } else {
        const status = await finishFailure(row, leaseToken, result);
        if (status === "PENDING") {
          if (result.deferredUntil) stats.deferred += 1;
          else stats.retried += 1;
        } else if (status === "DEAD") {
          stats.dead += 1;
          if (shouldAlertDead(row)) stats.alertableDead += 1;
        } else if (status === "SKIPPED") stats.skipped += 1;
      }
    } catch (error) {
      stats.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      apiConsole.error("[NotificationOutbox] 发送异常:", { id: row.id, error: message });
      // 异常路径也必须按终态计数：达到重试上限的死信若只计入 failed，
      // cron 层的死信告警（stats.dead）会漏报。
      const status = await finishFailure(row, leaseToken, {
        ok: false,
        retryable: true,
        error: message,
      }).catch((updateError) => {
        apiConsole.error("[NotificationOutbox] 失败状态写入失败:", updateError);
        return null;
      });
      if (status === "DEAD") {
        stats.dead += 1;
        if (shouldAlertDead(row)) stats.alertableDead += 1;
      } else if (status === "SKIPPED") stats.skipped += 1;
      else if (status === "PENDING") stats.retried += 1;
    }
  };

  // 有限并发发送：串行时单条供应商超时（10-15s）会拖慢整轮，故障恢复后积压消化过慢
  const SEND_CONCURRENCY = 3;
  for (let i = 0; i < rows.length; i += SEND_CONCURRENCY) {
    await Promise.all(rows.slice(i, i + SEND_CONCURRENCY).map(processRow));
  }

  return stats;
}

export async function requeueNotificationOutbox(id: string): Promise<boolean> {
  const row = await prisma.notificationOutbox.findUnique({
    where: { id },
    select: { idempotencyKey: true, channel: true, eventType: true, payload: true },
  });
  const updated = await prisma.notificationOutbox.updateMany({
    where: { id, status: { in: ["DEAD", "SKIPPED"] } },
    data: {
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(),
      lastError: null,
      leaseToken: null,
      lockedUntil: null,
    },
  });
  if (row && updated.count > 0) {
    await updateNotificationDelivery({
      idempotencyKey: row.idempotencyKey,
      groupKey: deliveryGroupKey(row),
      channel: row.channel,
      eventType: row.eventType,
      status: "PENDING",
      lastError: null,
    });
  }
  return updated.count > 0;
}

export async function discardNotificationOutbox(id: string): Promise<boolean> {
  const row = await prisma.notificationOutbox.findUnique({
    where: { id },
    select: { idempotencyKey: true, channel: true, eventType: true, payload: true },
  });
  const updated = await prisma.notificationOutbox.updateMany({
    where: { id, status: { in: ["PENDING", "DEAD", "SKIPPED"] } },
    data: {
      status: "SKIPPED",
      lastError: "管理员已丢弃",
      leaseToken: null,
      lockedUntil: null,
    },
  });
  if (row && updated.count > 0) {
    await updateNotificationDelivery({
      idempotencyKey: row.idempotencyKey,
      groupKey: deliveryGroupKey(row),
      channel: row.channel,
      eventType: row.eventType,
      status: "SKIPPED",
      lastError: "管理员已丢弃",
    });
  }
  return updated.count > 0;
}

export async function getNotificationDeliveryStatuses(ids: string[]) {
  return prisma.notificationOutbox.findMany({
    where: { id: { in: ids.slice(0, 100) } },
    select: {
      id: true,
      status: true,
      providerMessageId: true,
      sentAt: true,
      lastError: true,
      updatedAt: true,
    },
  });
}

/** 清理已终态的历史通知（普通通知默认 180 天，敏感通知默认 7 天） */
export async function cleanupNotificationOutbox(
  retentionDays = Number(process.env.NOTIFICATION_OUTBOX_RETENTION_DAYS || 180),
  sensitiveRetentionDays = Number(process.env.NOTIFICATION_SENSITIVE_OUTBOX_RETENTION_DAYS || 7)
): Promise<number> {
  const days = Number.isFinite(retentionDays) ? Math.max(1, retentionDays) : 180;
  const sensitiveDays = Number.isFinite(sensitiveRetentionDays)
    ? Math.max(1, sensitiveRetentionDays)
    : 7;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const sensitiveCutoff = new Date(Date.now() - sensitiveDays * 24 * 60 * 60 * 1000);
  const sensitiveEvents = [...SENT_PAYLOAD_SCRUB_EVENTS];
  const sensitiveDeleted = await prisma.notificationOutbox.deleteMany({
    where: {
      status: { in: ["SENT", "DEAD", "SKIPPED"] },
      updatedAt: { lt: sensitiveCutoff },
      OR: [{ channel: "SMS" }, { eventType: { in: sensitiveEvents } }],
    },
  });
  const deleted = await prisma.notificationOutbox.deleteMany({
    where: {
      status: { in: ["SENT", "DEAD", "SKIPPED"] },
      channel: { not: "SMS" },
      eventType: { notIn: sensitiveEvents },
      updatedAt: { lt: cutoff },
    },
  });
  // 投递投影是长期历史查询副本：仅在超过普通保留期、无 Outbox 且无对应告警审计
  // （admin_alert_sent）引用时清理，绝不能仅因 Outbox 到期就删除历史告警状态。
  await cleanupOrphanNotificationDeliveryProjections(cutoff);
  return sensitiveDeleted.count + deleted.count;
}

async function cleanupOrphanNotificationDeliveryProjections(cutoff: Date): Promise<void> {
  if (typeof prisma.$executeRaw !== "function") return;
  try {
    await prisma.$executeRaw`
      DELETE FROM "NotificationDeliveryProjection" AS p
      WHERE p."updatedAt" < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationOutbox" AS o
          WHERE o."idempotencyKey" = p."idempotencyKey"
        )
        AND NOT EXISTS (
          SELECT 1 FROM "AuditLog" AS a
          WHERE a."action" = 'admin_alert_sent'
            AND (
              a."detail"->>'idempotencyKey' = p."groupKey"
              OR a."detail"->>'idempotencyKey' = p."idempotencyKey"
            )
        )
    `;
  } catch (error) {
    apiConsole.error("[NotificationOutbox] 清理孤立投递投影失败:", error);
  }
}

/** 账号注销：删除未发送/死信，脱敏已发送记录中的 recipient/payload */
export async function purgeNotificationOutboxForUser(tx: Tx, userId: string): Promise<void> {
  if (!tx.notificationOutbox) {
    if (process.env.NODE_ENV === "test") return;
    throw new Error("NOTIFICATION_OUTBOX_UNAVAILABLE");
  }
  const doomed = await tx.notificationOutbox.findMany({
    where: { userId, status: { in: ["PENDING", "SENDING", "DEAD"] } },
    select: { idempotencyKey: true },
  });
  await tx.notificationOutbox.deleteMany({
    where: { userId, status: { in: ["PENDING", "SENDING", "DEAD"] } },
  });
  if (doomed.length > 0 && tx.notificationDeliveryProjection?.deleteMany) {
    await tx.notificationDeliveryProjection.deleteMany({
      where: { idempotencyKey: { in: doomed.map((row) => row.idempotencyKey) } },
    });
  }
  await tx.notificationOutbox.updateMany({
    where: { userId },
    data: {
      recipient: Prisma.JsonNull,
      payload: {},
      aggregateId: null,
      lastError: null,
    },
  });
}
