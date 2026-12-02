/**
 * 官网表单（留言/求职）WeCom 通知：按目标逐群立即发送，失败的群独立写入通知 Outbox。
 *
 * 注意：本模块依赖 notification-outbox，而 notification-adapters 依赖 wecom，
 * 因此该 helper 不能放进 wecom.ts，否则会形成循环依赖。
 *
 * 设计要点：
 * - 每个 webhook 目标（综合/运营/招聘群）独立发送、独立入队重试，某个群失败
 *   不会导致其他已成功的群在重试时重复接收；
 * - payload 只存目标角色（main/ops/jobs），不存含密钥的 webhook URL，
 *   重试时按角色重新解析当前环境变量；
 * - 完全未配置 webhook 时入队一条无 target 的记录，worker 判定为不可重试
 *   进入 SKIPPED，管理端 /admin/notification-outbox 可见，避免配置缺失无感知；
 * - 最终失败进入 DEAD 并触发告警，通知不再静默丢失。
 */
import {
  resolveWecomTargets,
  sendWecomNotificationToTarget,
  type WecomNotificationType,
  type WecomTargetId,
} from "@/lib/wecom";
import { enqueueNotification } from "@/lib/notification-outbox";
import { apiConsole } from "@/lib/logger";

interface WecomNotifyInput {
  content: string;
  type: WecomNotificationType;
  /** 幂等键前缀，建议携带业务记录 ID，如 contact:<id>；多目标时追加 :<target> */
  idempotencyKey: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
}

async function enqueueFallback(input: WecomNotifyInput, target?: WecomTargetId): Promise<void> {
  try {
    await enqueueNotification({
      idempotencyKey: target ? `${input.idempotencyKey}:${target}` : input.idempotencyKey,
      channel: "WECOM",
      eventType: input.eventType,
      payload: { content: input.content, wecomType: input.type, ...(target ? { target } : {}) },
      aggregateType: input.aggregateType ?? null,
      aggregateId: input.aggregateId ?? null,
    });
  } catch (error) {
    apiConsole.error(
      `[WeComNotify] ${input.eventType} Outbox 入队失败（目标 ${target ?? "default"}）:`,
      error
    );
  }
}

export async function sendWecomWithOutboxFallback(input: WecomNotifyInput): Promise<void> {
  const targets = resolveWecomTargets(input.type);
  if (targets.length === 0) {
    apiConsole.warn(`[WeComNotify] ${input.eventType} 未配置任何 webhook，转入 Outbox 等待处理`);
    await enqueueFallback(input);
    return;
  }

  await Promise.all(
    targets.map(async ({ id }) => {
      const result = await sendWecomNotificationToTarget(input.content, id);
      if (result.success) return;
      apiConsole.error(
        `[WeComNotify] ${input.eventType} 目标 ${id} 发送失败，转入 Outbox 重试: ${result.error ?? "unknown"}`
      );
      await enqueueFallback(input, id);
    })
  );
}
