/**
 * 企业微信通知的站内告警历史与失败审计。
 *
 * 所有告警/审批/BA 等运营通知统一写 `admin_alert_sent`（含 delivery 状态），
 * 失败另写 `alert_delivery_failed`；/admin/alerts 读取 admin_alert_sent。
 */
import { createAuditLog } from "./audit";
import { apiConsole } from "./logger";
import { maskAuditText } from "./audit-sanitize";
import type { WecomNotificationType } from "./wecom";

export type NotificationDelivery = "sent" | "queued" | "failed" | "suppressed";

export interface RecordAlertSentInput {
  title: string;
  type: WecomNotificationType;
  eventKey?: string;
  ruleKey: string | null;
  lines: string[];
  delivery: NotificationDelivery;
  idempotencyKey?: string;
  targets?: string[];
  suppressedTargets?: string[];
}

/** 写入站内告警历史（best-effort，不影响企业微信发送/重试）。 */
export async function recordAlertSent(input: RecordAlertSentInput): Promise<void> {
  await createAuditLog({
    action: "admin_alert_sent",
    targetType: "notification",
    targetId: input.ruleKey ?? undefined,
    detail: {
      ruleKey: input.ruleKey,
      type: input.type,
      ...(input.eventKey ? { eventKey: input.eventKey } : {}),
      title: maskAuditText(input.title),
      lines: input.lines.map((line) => maskAuditText(line)),
      delivery: input.delivery,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.targets && input.targets.length > 0 ? { targets: input.targets } : {}),
      ...(input.suppressedTargets && input.suppressedTargets.length > 0
        ? { suppressedTargets: input.suppressedTargets }
        : {}),
    },
    outcome: input.delivery === "failed" ? "FAILURE" : "SUCCESS",
    source: "SYSTEM",
  }).catch((error) => apiConsole.error("[NotificationAudit] 告警历史写入异常:", error));
}

/** 告警投递失败落审计（best-effort）。 */
export function recordAlertDeliveryFailure(
  title: string,
  type: WecomNotificationType,
  error?: string,
  ruleKey?: string | null
): void {
  void createAuditLog({
    action: "alert_delivery_failed",
    targetType: "notification",
    targetId: ruleKey ?? undefined,
    detail: {
      title: maskAuditText(title),
      type,
      error: maskAuditText(error ?? "unknown"),
      ruleKey: ruleKey ?? null,
    },
    outcome: "FAILURE",
    source: "SYSTEM",
  }).catch((auditError) =>
    apiConsole.error("[NotificationAudit] 告警失败审计写入异常:", auditError)
  );
}
