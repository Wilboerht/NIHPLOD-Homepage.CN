import { enqueueNotification } from "@/lib/notification-outbox";

export async function enqueueSecurityActionNotification(params: {
  userId: string;
  phone: string;
  action: string;
  reference: string;
}): Promise<void> {
  await enqueueNotification({
    idempotencyKey: `security-action:${params.reference}:sms`,
    channel: "SMS",
    eventType: "security_action",
    templateKey: "security_action",
    userId: params.userId,
    recipient: { phone: params.phone },
    payload: { action: params.action, time: new Date().toISOString() },
    aggregateType: "user_security",
    aggregateId: params.reference,
  });
}

/** 安全短信通知类型：与 notification-adapters 的短信模板 key 一一对应 */
export type SecuritySmsKind = "password_changed" | "phone_changed" | "admin_password_reset";

/**
 * 安全类短信（密码变更/换绑旧号/管理员重置密码）统一走 Outbox：
 * 由 cron worker 发送，失败指数退避重试，不再直发后静默丢失。
 * 调用方仍按 fail-soft 使用（入队失败仅记日志，不阻断主流程）。
 */
export async function enqueueSecuritySmsNotification(params: {
  kind: SecuritySmsKind;
  phone: string;
  userId?: string | null;
  /** 业务事件唯一标识（如 `${userId}:${操作时间戳}`），用于入队幂等 */
  reference: string;
}): Promise<void> {
  await enqueueNotification({
    idempotencyKey: `security-sms:${params.kind}:${params.reference}`,
    channel: "SMS",
    eventType: params.kind,
    templateKey: params.kind,
    userId: params.userId ?? null,
    recipient: { phone: params.phone },
    // 记录操作发生时间，worker 重试时仍展示实际操作时间而非发送时间
    payload: { time: new Date().toISOString() },
    aggregateType: "user_security",
    aggregateId: params.reference,
  });
}
