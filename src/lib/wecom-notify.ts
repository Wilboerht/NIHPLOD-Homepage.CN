/**
 * 官网表单（留言/求职）WeCom 通知：立即发送，失败时写入通知 Outbox 兜底。
 *
 * 注意：本模块依赖 notification-outbox，而 notification-adapters 依赖 wecom，
 * 因此该 helper 不能放进 wecom.ts，否则会形成循环依赖。
 *
 * 兜底语义：首次发送失败（含 webhook 未配置）后入队，由 cron worker 指数退避
 * 重试；最终失败进入 DEAD/SKIPPED，管理端 /admin/notification-outbox 可见并告警，
 * 避免留言/简历"已入库但运营无感知"。
 */
import { sendWecomNotification, type WecomNotificationType } from "@/lib/wecom";
import { enqueueNotification } from "@/lib/notification-outbox";
import { apiConsole } from "@/lib/logger";

export async function sendWecomWithOutboxFallback(input: {
  content: string;
  type: WecomNotificationType;
  /** 幂等键，建议携带业务记录 ID，如 contact:<id> */
  idempotencyKey: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
}): Promise<void> {
  const result = await sendWecomNotification(input.content, input.type);
  if (result.success) return;

  apiConsole.error(
    `[WeComNotify] ${input.eventType} 即时发送失败，转入 Outbox 重试: ${result.error ?? "unknown"}`
  );
  try {
    await enqueueNotification({
      idempotencyKey: input.idempotencyKey,
      channel: "WECOM",
      eventType: input.eventType,
      payload: { content: input.content, wecomType: input.type },
      aggregateType: input.aggregateType ?? null,
      aggregateId: input.aggregateId ?? null,
    });
  } catch (error) {
    apiConsole.error(`[WeComNotify] ${input.eventType} Outbox 入队失败:`, error);
  }
}
