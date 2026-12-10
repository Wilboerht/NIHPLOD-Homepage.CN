/**
 * 管理端系统告警的共享模型。
 *
 * 头部常驻入口（SystemAlertIndicator）、仪表盘面板（SystemAlertsPanel）、
 * `/api/admin/nav-counts` 与生命周期同步任务必须使用同一套定义，避免口径漂移。
 */

export type SystemAlertSeverity = "warning" | "danger";

export interface SystemAlertDefinition {
  key: string;
  label: string;
  href: string;
  severity: SystemAlertSeverity;
}

export interface SystemAlert {
  key: string;
  label: string;
  count: number;
  href: string;
  /** 缺省按 warning 渲染，兼容旧响应 */
  severity?: SystemAlertSeverity;
}

export interface SystemAlertCounts {
  /** 注销执行失败（users:read + users:security:write） */
  failedAccountDeletions?: number;
  /** 资料/状态 Webhook 与 Backchannel 失败队列（webhooks:read） */
  webhookFailures?: number;
  /** 近 24 小时定时任务失败运行次数（cron:read） */
  cronFailures24h?: number;
  /** 临近过期（APPROVAL_EXPIRING_SOON_MS 窗口）且待处理的审批（approvals:review） */
  pendingApprovalsExpiringSoon?: number;
  /** 已启用邮箱账号的同步异常（email:read） */
  emailSyncFailures?: number;
}

export type SystemAlertKey =
  "account-deletions" | "webhooks" | "cron" | "approvals-expiring" | "email-sync";

/**
 * 固定顺序：注销失败 → 通知投递失败 → 定时任务 → 审批临期 → 邮件同步。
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
    key: "email-sync",
    label: "邮件同步异常",
    href: "/admin/email",
    severity: "warning",
  },
] as const;

const DEFINITION_BY_KEY = new Map(
  SYSTEM_ALERT_DEFINITIONS.map((definition) => [definition.key, definition])
);

export function getSystemAlertDefinition(key: string): SystemAlertDefinition | null {
  return DEFINITION_BY_KEY.get(key) ?? null;
}

function countForDefinition(counts: SystemAlertCounts, key: SystemAlertKey): number | undefined {
  switch (key) {
    case "account-deletions":
      return counts.failedAccountDeletions;
    case "webhooks":
      return counts.webhookFailures;
    case "cron":
      return counts.cronFailures24h;
    case "approvals-expiring":
      return counts.pendingApprovalsExpiringSoon;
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
    const count = countForDefinition(counts, definition.key as SystemAlertKey);
    if (typeof count !== "number" || count <= 0) continue;
    alerts.push({ ...definition, count });
  }
  return alerts;
}

/** 是否存在需要 danger 强调的告警 */
export function hasDangerAlert(alerts: readonly SystemAlert[]): boolean {
  return alerts.some((alert) => alert.severity === "danger");
}
