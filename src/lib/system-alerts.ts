/**
 * 管理端系统告警的共享模型。
 *
 * 头部常驻入口（SystemAlertIndicator）、仪表盘面板（SystemAlertsPanel）、
 * `/api/admin/nav-counts` 与生命周期同步任务必须使用同一套定义，避免口径漂移。
 */
import type { AdminPermission } from "./admin-permissions";

export type SystemAlertSeverity = "warning" | "danger";

export type SystemAlertKey =
  | "account-deletions"
  | "notification-outbox"
  | "webhooks"
  | "cron"
  | "approvals-expiring"
  | "email-send"
  | "email-sync";

export interface SystemAlertDefinition {
  key: SystemAlertKey;
  label: string;
  href: string;
  severity: SystemAlertSeverity;
}

export interface SystemAlert {
  key: SystemAlertKey;
  label: string;
  count: number;
  href: string;
  /** 缺省按 warning 渲染，兼容旧响应 */
  severity?: SystemAlertSeverity;
}

export interface SystemAlertCounts {
  /** 注销执行失败（users:read + users:security:write） */
  failedAccountDeletions?: number;
  /** 事务通知死信与超过 30 分钟未完成的通知（notifications:read） */
  notificationFailures?: number;
  /** 资料/状态 Webhook 与 Backchannel 失败队列（webhooks:read） */
  webhookFailures?: number;
  /** 近 24 小时定时任务失败运行次数（cron:read） */
  cronFailures24h?: number;
  /** 临近过期（APPROVAL_EXPIRING_SOON_MS 窗口）且待处理的审批（approvals:review） */
  pendingApprovalsExpiringSoon?: number;
  /** 邮件最终失败或部分送达（email:read） */
  emailSendFailures?: number;
  /** 已启用邮箱账号的同步异常（email:read） */
  emailSyncFailures?: number;
}

export interface SystemAlertAccessRule {
  /** 缺一不可的权限 */
  allOf?: readonly AdminPermission[];
  /** 满足任意一个即可 */
  anyOf?: readonly AdminPermission[];
}

/**
 * 各告警的可见权限，必须与 nav-counts / 仪表盘的计数裁剪口径一致。
 * 忽略告警时也按同一规则校验，避免越权隐藏自己本来看不到的内容。
 */
export const SYSTEM_ALERT_ACCESS: Record<SystemAlertKey, SystemAlertAccessRule> = {
  "account-deletions": { allOf: ["users:read", "users:security:write"] },
  "notification-outbox": { anyOf: ["notifications:read"] },
  webhooks: { anyOf: ["webhooks:read"] },
  cron: { anyOf: ["cron:read"] },
  "approvals-expiring": { anyOf: ["approvals:review"] },
  "email-send": { anyOf: ["email:read"] },
  "email-sync": { anyOf: ["email:read"] },
};

/** 判断管理员是否可查看/忽略某个告警（与 nav-counts、仪表盘口径一致）。 */
export function canAccessSystemAlert(
  alertKey: string,
  can: (permission: AdminPermission) => boolean
): boolean {
  if (!isSystemAlertKey(alertKey)) return false;
  const rule = SYSTEM_ALERT_ACCESS[alertKey];
  if (rule.allOf && !rule.allOf.every(can)) return false;
  if (rule.anyOf && !rule.anyOf.some(can)) return false;
  return true;
}

/**
 * 固定顺序：注销/事务通知/Webhook 失败 → 定时任务 → 审批临期 → 邮件发送/同步。
 * danger 级排在前两位，前端无需再次排序。
 */
export const SYSTEM_ALERT_DEFINITIONS: readonly SystemAlertDefinition[] = [
  {
    key: "account-deletions",
    label: "注销执行失败",
    href: "/admin/account-deletions",
    severity: "danger",
  },
  {
    key: "notification-outbox",
    label: "事务通知死信或积压",
    href: "/admin/notification-outbox",
    severity: "danger",
  },
  {
    key: "webhooks",
    label: "通知投递失败",
    href: "/admin/webhook-failures",
    severity: "danger",
  },
  {
    key: "cron",
    label: "定时任务失败次数",
    href: "/admin/cron-tasks",
    severity: "warning",
  },
  {
    key: "approvals-expiring",
    label: "审批即将过期",
    href: "/admin/approvals?status=PENDING&expiring=1",
    severity: "warning",
  },
  {
    key: "email-send",
    label: "邮件发送失败或部分送达",
    href: "/admin/email",
    severity: "warning",
  },
  {
    key: "email-sync",
    label: "邮件持续同步异常",
    href: "/admin/email",
    severity: "warning",
  },
] as const;

const SYSTEM_ALERT_KEY_SET: ReadonlySet<string> = new Set(
  SYSTEM_ALERT_DEFINITIONS.map((definition) => definition.key)
);

export function isSystemAlertKey(value: string): value is SystemAlertKey {
  return SYSTEM_ALERT_KEY_SET.has(value);
}

const DEFINITION_BY_KEY = new Map(
  SYSTEM_ALERT_DEFINITIONS.map((definition) => [definition.key, definition])
);

export function getSystemAlertDefinition(key: string): SystemAlertDefinition | null {
  if (!isSystemAlertKey(key)) return null;
  return DEFINITION_BY_KEY.get(key) ?? null;
}

function countForDefinition(counts: SystemAlertCounts, key: SystemAlertKey): number | undefined {
  switch (key) {
    case "account-deletions":
      return counts.failedAccountDeletions;
    case "notification-outbox":
      return counts.notificationFailures;
    case "webhooks":
      return counts.webhookFailures;
    case "cron":
      return counts.cronFailures24h;
    case "approvals-expiring":
      return counts.pendingApprovalsExpiringSoon;
    case "email-send":
      return counts.emailSendFailures;
    case "email-sync":
      return counts.emailSyncFailures;
    default:
      return undefined;
  }
}

/** 统一构建系统告警列表（过滤 0/undefined，保持固定顺序）。 */
export function buildSystemAlerts(counts: SystemAlertCounts): SystemAlert[] {
  const alerts: SystemAlert[] = [];
  for (const definition of SYSTEM_ALERT_DEFINITIONS) {
    const count = countForDefinition(counts, definition.key);
    if (typeof count !== "number" || count <= 0) continue;
    alerts.push({ ...definition, count });
  }
  return alerts;
}

/** 是否存在需要 danger 强调的告警 */
export function hasDangerAlert(alerts: readonly SystemAlert[]): boolean {
  return alerts.some((alert) => alert.severity === "danger");
}

export interface SystemAlertDismissalSnapshot {
  alertKey: string;
  count: number;
}

/**
 * 过滤当前管理员已忽略且未恶化的告警：
 * 当前计数 ≤ 忽略时计数 → 仍然隐藏；计数继续上升 → 重新提醒。
 */
export function applySystemAlertDismissals(
  alerts: readonly SystemAlert[],
  dismissals: readonly SystemAlertDismissalSnapshot[]
): SystemAlert[] {
  if (dismissals.length === 0) return [...alerts];
  // 个人与全局忽略可能同时存在：同一 alertKey 取最大 count 快照，避免记录顺序导致旧快照覆盖新快照
  const dismissedCountByKey = new Map<string, number>();
  for (const item of dismissals) {
    const previous = dismissedCountByKey.get(item.alertKey);
    dismissedCountByKey.set(
      item.alertKey,
      previous === undefined ? item.count : Math.max(previous, item.count)
    );
  }
  return alerts.filter((alert) => {
    const dismissedCount = dismissedCountByKey.get(alert.key);
    return dismissedCount === undefined || alert.count > dismissedCount;
  });
}
