/**
 * 企业微信统一投递：
 * - deliverWecomNotification：按目标逐群即时发送，失败的目标单独进入通知 Outbox 重试；
 * - enqueueWecomNotification：只入队不即时发送，供 BA 举报等需要严格幂等的通知使用。
 *
 * 放到独立模块，避免 wecom.ts → Outbox → adapters → wecom 的循环依赖。
 */
import {
  sendWecomNotificationToTarget,
  type WecomNotificationType,
  type WecomTargetId,
} from "@/lib/wecom";
import { resolveWecomEventTargets } from "@/lib/wecom-routing";
import type { WecomEventKey } from "@/lib/wecom-events";
import { enqueueNotificationWithResult } from "@/lib/notification-outbox";
import { apiConsole } from "@/lib/logger";
import { claimNotificationDelivery, updateNotificationDelivery } from "@/lib/notification-delivery";

export type WecomDeliveryStatus = "sent" | "queued" | "failed" | "suppressed";

export interface WecomEventInput {
  content: string;
  type: WecomNotificationType;
  /** 事件级路由 key；未知 key 会按 type 旧规则兜底。 */
  eventKey?: WecomEventKey;
  /** 同一业务事件/告警实例的幂等键；多目标会追加 :<target> */
  idempotencyKey: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
  /** 业务通知在完全未配置 webhook 时入队一条无 target 记录，便于后台发现配置缺失 */
  enqueueWhenUnconfigured?: boolean;
  /** 调用方进一步收窄目标（如按邮箱通知配置），不能扩大路由允许范围 */
  targetAllowlist?: readonly WecomTargetId[];
}

export interface WecomDeliveryResult {
  status: WecomDeliveryStatus;
  configured: boolean;
  sent: WecomTargetId[];
  queued: WecomTargetId[];
  failed: Array<{ target: WecomTargetId | "none"; error: string }>;
  /** 被事件路由关闭/临时静音的目标 */
  suppressed?: WecomTargetId[];
}

function enqueuePayload(input: WecomEventInput, target?: WecomTargetId) {
  return {
    idempotencyKey: target ? `${input.idempotencyKey}:${target}` : input.idempotencyKey,
    channel: "WECOM" as const,
    eventType: input.eventType,
    payload: {
      content: input.content,
      wecomType: input.type,
      ...(input.eventKey ? { eventKey: input.eventKey } : {}),
      ...(target ? { target } : {}),
    },
    aggregateType: input.aggregateType ?? null,
    aggregateId: input.aggregateId ?? null,
    deliveryGroupKey: input.idempotencyKey,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 即时发送；失败的目标逐 target 写 Outbox，返回整体投递状态。 */
export async function deliverWecomNotification(
  input: WecomEventInput
): Promise<WecomDeliveryResult> {
  const routing = await resolveWecomEventTargets(input.eventKey, input.type);
  const allowlist = input.targetAllowlist;
  const targets = allowlist
    ? routing.targets.filter((target) => allowlist.includes(target.id))
    : routing.targets;
  const filteredByCaller = targets.length === 0 && routing.targets.length > 0;

  if (targets.length === 0) {
    if (filteredByCaller) {
      return {
        status: "suppressed",
        configured: routing.configured,
        sent: [],
        queued: [],
        failed: [],
        suppressed: routing.targets.map((target) => target.id),
      };
    }
    if (routing.suppressed) {
      apiConsole.info(
        `[WeComDelivery] ${input.eventType} 已按路由静音/关闭: ${routing.suppressedTargets.join(",") || "-"}`
      );
      return {
        status: "suppressed",
        configured: routing.configured,
        sent: [],
        queued: [],
        failed: [],
        suppressed: routing.suppressedTargets,
      };
    }
    if (routing.unconfiguredTargets.length > 0) {
      apiConsole.warn(
        `[WeComDelivery] ${input.eventType} 目标未配置 webhook，已跳过: ${routing.unconfiguredTargets.join(",")}`
      );
      if (!input.enqueueWhenUnconfigured) {
        return {
          status: "suppressed",
          configured: routing.configured,
          sent: [],
          queued: [],
          failed: [],
          suppressed: routing.unconfiguredTargets,
        };
      }
    }
    if (!input.enqueueWhenUnconfigured) {
      apiConsole.warn(`[WeComDelivery] ${input.eventType} 未配置任何 webhook，告警无法投递`);
      return {
        status: "failed",
        configured: false,
        sent: [],
        queued: [],
        failed: [{ target: "none", error: "WECOM webhook not configured" }],
      };
    }
    try {
      await enqueueNotificationWithResult(enqueuePayload(input));
      return { status: "queued", configured: false, sent: [], queued: [], failed: [] };
    } catch (error) {
      apiConsole.error("[WeComDelivery] 未配置 webhook 且入队失败:", error);
      return {
        status: "failed",
        configured: false,
        sent: [],
        queued: [],
        failed: [{ target: "none", error: errorMessage(error) }],
      };
    }
  }

  const results = await Promise.all(
    targets.map(async (target) => {
      const projectionInput = {
        idempotencyKey: `${input.idempotencyKey}:${target.id}`,
        groupKey: input.idempotencyKey,
        channel: "WECOM" as const,
        eventType: input.eventType,
      };
      // 先原子占位再发送：重复请求/重试同一 idempotencyKey 不会重复发群消息
      const claim = await claimNotificationDelivery(projectionInput);
      if (claim === "already_sent") {
        return { target: target.id, outcome: "sent" as const, error: null };
      }
      if (claim === "already_queued" || claim === "in_progress") {
        return { target: target.id, outcome: "queued" as const, error: null };
      }
      if (claim === "already_terminal") {
        return { target: target.id, outcome: "suppressed" as const, error: null };
      }

      const result = await sendWecomNotificationToTarget(input.content, target.id).catch(
        (error: unknown) => ({
          success: false as const,
          error: errorMessage(error),
          retryable: true,
        })
      );
      if (result.success) {
        await updateNotificationDelivery({
          ...projectionInput,
          status: "SENT",
          lastError: null,
        });
        return { target: target.id, outcome: "sent" as const, error: null };
      }
      if (result.retryable === false) {
        // Webhook 已停用/未配置等永久配置错误：不进入重试 Outbox，标记终态并记录失败，避免告警风暴和死信堆积
        await updateNotificationDelivery({
          ...projectionInput,
          status: "SKIPPED",
          lastError: result.error ?? "WeCom 永久配置错误",
        });
        return {
          target: target.id,
          outcome: "failed" as const,
          error: result.error ?? "WeCom 永久配置错误",
        };
      }
      try {
        await enqueueNotificationWithResult(enqueuePayload(input, target.id));
        await updateNotificationDelivery({
          ...projectionInput,
          status: "PENDING",
          lastError: null,
        });
        return { target: target.id, outcome: "queued" as const, error: null };
      } catch (error) {
        apiConsole.error(
          `[WeComDelivery] ${input.eventType} 目标 ${target.id} 发送失败且入队失败:`,
          error
        );
        // 保持 SENDING 作为短租约：2 分钟后重复调用可抢占重试；同时返回失败给调用方
        await updateNotificationDelivery({
          ...projectionInput,
          status: "SENDING",
          lastError: errorMessage(error),
        });
        return { target: target.id, outcome: "failed" as const, error: errorMessage(error) };
      }
    })
  );

  const sent = results.filter((row) => row.outcome === "sent").map((row) => row.target);
  const queued = results.filter((row) => row.outcome === "queued").map((row) => row.target);
  const terminalSkipped = results
    .filter((row) => row.outcome === "suppressed")
    .map((row) => row.target);
  const failed = results
    .filter((row) => row.outcome === "failed")
    .map((row) => ({ target: row.target, error: row.error ?? "send failed" }));

  const status: WecomDeliveryStatus =
    failed.length > 0
      ? "failed"
      : queued.length > 0
        ? "queued"
        : sent.length > 0
          ? "sent"
          : "suppressed";
  const suppressed = [
    ...routing.suppressedTargets,
    ...routing.unconfiguredTargets,
    ...terminalSkipped,
  ];

  return {
    status,
    configured: true,
    sent,
    queued,
    failed,
    ...(suppressed.length > 0 ? { suppressed } : {}),
  };
}

export interface EnqueueWecomResult {
  targets: WecomTargetId[];
  created: boolean;
  ids: string[];
  /** 路由主动关闭/静音，调用方不应视为配置缺失失败 */
  suppressed?: boolean;
}

/** 仅入队：所有目标独立写入 Outbox，由 worker 发送；重复调用返回已有记录。 */
export async function enqueueWecomNotification(
  input: WecomEventInput
): Promise<EnqueueWecomResult> {
  const routing = await resolveWecomEventTargets(input.eventKey, input.type);
  const allowlist = input.targetAllowlist;
  const targets = allowlist
    ? routing.targets.filter((target) => allowlist.includes(target.id))
    : routing.targets;
  if (targets.length === 0) {
    if (allowlist && routing.targets.length > 0) {
      return { targets: [], created: false, ids: [], suppressed: true };
    }
    if (routing.suppressed) {
      return { targets: [], created: false, ids: [], suppressed: true };
    }
    if (input.enqueueWhenUnconfigured) {
      const row = await enqueueNotificationWithResult(enqueuePayload(input));
      return { targets: [], created: row.created, ids: [row.id] };
    }
    return { targets: [], created: false, ids: [] };
  }

  const rows = await Promise.all(
    targets.map((target) => enqueueNotificationWithResult(enqueuePayload(input, target.id)))
  );
  return {
    targets: targets.map((target) => target.id),
    created: rows.some((row) => row.created),
    ids: rows.map((row) => row.id),
  };
}
