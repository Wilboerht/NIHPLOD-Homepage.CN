/**
 * 官网表单（留言/求职/积分申请/兑换申请）WeCom 通知：按目标逐群立即发送，失败的群独立写入通知 Outbox。
 *
 * 实际投递逻辑已抽到 wecom-delivery（业务通知与告警/审批复用），本模块保留原有入口与幂等键约定。
 *
 * 设计要点：
 * - 每个 webhook 目标（综合/运营/招聘群）独立发送、独立入队重试，某个群失败
 *   不会导致其他已成功的群在重试时重复接收；
 * - payload 只存目标角色（main/ops/jobs/alerts），不存含密钥的 webhook URL，
 *   重试时按角色重新解析当前环境变量；
 * - 完全未配置 webhook 时入队一条无 target 的记录，worker 判定为不可重试
 *   进入 SKIPPED，管理端 /admin/notification-outbox 可见，避免配置缺失无感知；
 * - 最终失败进入 DEAD 并触发告警，通知不再静默丢失。
 */
import { deliverWecomNotification } from "./wecom-delivery";
import type { WecomEventKey } from "./wecom-events";
import type { WecomNotificationType } from "./wecom";

interface WecomNotifyInput {
  content: string;
  type: WecomNotificationType;
  eventKey?: WecomEventKey;
  /** 幂等键前缀，建议携带业务记录 ID，如 contact:<id>；多目标时追加 :<target> */
  idempotencyKey: string;
  eventType: string;
  aggregateType?: string;
  aggregateId?: string;
}

export async function sendWecomWithOutboxFallback(input: WecomNotifyInput): Promise<void> {
  await deliverWecomNotification({
    ...input,
    enqueueWhenUnconfigured: true,
  });
}
