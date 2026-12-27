/**
 * 企业微信告警基础设施：响应后异步发送、告警去重、失败入 Outbox 重试与站内历史。
 *
 * 供管理端系统告警与运营/审计/审批告警共用：
 * - claim 冷却后发送；发送失败的目标自动写通知 Outbox，由 cron 继续重试；
 * - 无配置/入队失败时释放冷却并写失败审计，避免一次故障吞掉整个冷却窗口；
 * - 所有记录写 admin_alert_sent（含 delivery 状态）供 /admin/alerts 展示。
 */
import { after } from "next/server";
import { prisma } from "./prisma";
import { apiConsole } from "./logger";
import { deliverWecomNotification, type WecomDeliveryResult } from "./wecom-delivery";
import type { WecomEventKey } from "./wecom-events";
import type { WecomNotificationType, WecomTargetId } from "./wecom";
import { recordAlertDeliveryFailure, recordAlertSent } from "./notification-audit";

/** 响应返回后执行；非请求上下文（cron/测试）直接 fire-and-forget */
export function runAfterResponse(task: () => Promise<void>, context = "告警"): void {
  // 必须把 Promise 返回给 after()，否则 Serverless/函数冻结时后台任务不会被等待
  const run = () =>
    task().catch((error) => {
      apiConsole.warn(`[${context}] 异步任务异常:`, error);
    });
  try {
    after(run);
  } catch {
    void run();
  }
}

export interface AlertClaim {
  claimed: boolean;
  claimedAt: Date | null;
}

/**
 * 告警去重：同一 ruleKey 在 cooldownMs 内只发送一次。
 * 复用 AuditAlertState 表（ruleKey 主键 + lastSentAt/lastCount）。
 *
 * 使用原子 upsert：只有“记录不存在”或“上次发送已超出冷却窗口”时才写入并返回，
 * 多实例并发扫描时也只会有一个实例 claim 成功，避免重复发送。
 * 返回 claimedAt 供失败时精确释放，不影响并发实例的新 claim。
 */
export async function claimAlertWithToken(
  ruleKey: string,
  count: number,
  cooldownMs: number,
  now = new Date()
): Promise<AlertClaim> {
  const cutoff = new Date(now.getTime() - cooldownMs);
  const rows = await prisma.$queryRaw<{ lastSentAt: Date }[]>`
    INSERT INTO "AuditAlertState" ("ruleKey", "lastSentAt", "lastCount", "updatedAt")
    VALUES (${ruleKey}, ${now}, ${count}, ${now})
    ON CONFLICT ("ruleKey") DO UPDATE
    SET "lastSentAt" = EXCLUDED."lastSentAt",
        "lastCount" = EXCLUDED."lastCount",
        "updatedAt" = EXCLUDED."updatedAt"
    WHERE "AuditAlertState"."lastSentAt" <= ${cutoff}
    RETURNING "lastSentAt"
  `;
  const claimedAt = rows[0]?.lastSentAt ?? null;
  return { claimed: Boolean(claimedAt), claimedAt };
}

/** 兼容入口：只返回是否 claim 成功。 */
export async function claimAlert(
  ruleKey: string,
  count: number,
  cooldownMs: number,
  now = new Date()
): Promise<boolean> {
  return (await claimAlertWithToken(ruleKey, count, cooldownMs, now)).claimed;
}

/** 发送失败且未进入 Outbox 时释放冷却，让下一轮扫描可以重试。 */
export async function releaseAlert(ruleKey: string, claimedAt: Date): Promise<void> {
  try {
    await prisma.auditAlertState.deleteMany({ where: { ruleKey, lastSentAt: claimedAt } });
  } catch (error) {
    apiConsole.warn("[AlertNotify] 释放告警冷却失败:", error);
  }
}

interface DeliverAlertInput {
  eventKey: WecomEventKey;
  type: WecomNotificationType;
  title: string;
  lines: string[];
  ruleKey: string | null;
  idempotencyKey: string;
  /** 仅投递指定目标（用于综合管理群/运营群差异化内容） */
  targetAllowlist?: readonly WecomTargetId[];
}

async function deliverAlert(input: DeliverAlertInput): Promise<WecomDeliveryResult> {
  const content = [`## ${input.title}`, "", ...input.lines].join("\n");
  let result: WecomDeliveryResult;
  try {
    result = await deliverWecomNotification({
      content,
      type: input.type,
      eventKey: input.eventKey,
      idempotencyKey: input.idempotencyKey,
      eventType: "alert_notification",
      aggregateType: "alert",
      aggregateId: input.ruleKey ?? undefined,
      ...(input.targetAllowlist ? { targetAllowlist: input.targetAllowlist } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = {
      status: "failed",
      configured: false,
      sent: [],
      queued: [],
      failed: [{ target: "none", error: message }],
    };
  }

  await recordAlertSent({
    title: input.title,
    type: input.type,
    eventKey: input.eventKey,
    ruleKey: input.ruleKey,
    lines: input.lines,
    delivery: result.status,
    idempotencyKey: input.idempotencyKey,
    targets: [...result.sent, ...result.queued],
    suppressedTargets: result.suppressed ?? [],
  });

  if (result.status === "failed") {
    const error =
      result.failed.map((item) => `${item.target}: ${item.error}`).join("; ") || "send failed";
    recordAlertDeliveryFailure(input.title, input.type, error, input.ruleKey);
  }
  return result;
}

/** 发送 Markdown 告警（无冷却；失败目标自动入 Outbox）。 */
export function sendAlert(
  eventKey: WecomEventKey,
  type: WecomNotificationType,
  title: string,
  lines: string[],
  idempotencyKey = `alert:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
): void {
  runAfterResponse(async () => {
    await deliverAlert({ eventKey, type, title, lines, ruleKey: null, idempotencyKey });
  }, "AlertNotify");
}

export interface NotifyWithCooldownParams {
  eventKey: WecomEventKey;
  ruleKey: string;
  count: number;
  cooldownMs: number;
  type: WecomNotificationType;
  title: string;
  lines: string[];
  /** 仅投递指定目标（用于同一事件给不同群发送差异化内容） */
  targetAllowlist?: readonly WecomTargetId[];
}

/** 带冷却告警的可等待版本：供独立脚本/cron 在退出前确保发送与入队完成。 */
export async function notifyWithCooldownAsync(params: NotifyWithCooldownParams): Promise<void> {
  const { eventKey, ruleKey, count, cooldownMs, type, title, lines, targetAllowlist } = params;
  let claimedAt: Date | null = null;
  try {
    const claim = await claimAlertWithToken(ruleKey, count, cooldownMs);
    if (!claim.claimed) return;
    claimedAt = claim.claimedAt;
  } catch (error) {
    // 去重检查依赖数据库；数据库异常时宁可重复发送，也不能静默丢失告警
    apiConsole.warn("[AlertNotify] 告警去重检查失败，继续发送:", error);
    claimedAt = new Date();
  }

  const idempotencyKey = `alert:${ruleKey}:${claimedAt?.getTime() ?? Date.now()}`;
  const result = await deliverAlert({
    eventKey,
    type,
    title,
    lines,
    ruleKey,
    idempotencyKey,
    ...(targetAllowlist ? { targetAllowlist } : {}),
  });

  // 无配置/入队失败：没有后续重试，释放冷却让下一轮扫描重新尝试
  if (result.status === "failed" && claimedAt) {
    await releaseAlert(ruleKey, claimedAt);
  }
}

/** 带冷却的告警：先 claim 再发送；失败且未能入队时释放冷却。 */
export function notifyWithCooldown(params: NotifyWithCooldownParams): void {
  runAfterResponse(() => notifyWithCooldownAsync(params), "AlertNotify");
}

/** 无冷却的运营通知（审批等）：写告警历史，失败自动入 Outbox。 */
export function notifyOperationalEvent(params: {
  eventKey: WecomEventKey;
  idempotencyKey: string;
  type: WecomNotificationType;
  title: string;
  lines: string[];
  ruleKey?: string | null;
  targetAllowlist?: readonly WecomTargetId[];
}): void {
  runAfterResponse(async () => {
    await deliverAlert({
      eventKey: params.eventKey,
      type: params.type,
      title: params.title,
      lines: params.lines,
      ruleKey: params.ruleKey ?? params.idempotencyKey,
      idempotencyKey: params.idempotencyKey,
      ...(params.targetAllowlist ? { targetAllowlist: params.targetAllowlist } : {}),
    });
  }, "NotificationAudit");
}
