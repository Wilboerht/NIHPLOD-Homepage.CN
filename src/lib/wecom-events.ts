/**
 * 企业微信通知事件注册表（唯一事实源）。
 *
 * 事件 key 用于路由控制；type 仅保留为 Outbox 的 wecomType 兼容字段。
 * 默认目标只在这里维护，数据库只存覆盖项。
 */
import type { WecomNotificationType, WecomTargetId } from "@/lib/wecom";

export type WecomEventCategory =
  "business" | "ba" | "approval" | "system" | "audit" | "ops" | "support" | "email";

export interface WecomEventDefinition {
  key: string;
  label: string;
  description?: string;
  category: WecomEventCategory;
  type: WecomNotificationType;
  defaultTargets: readonly WecomTargetId[];
  /** 首版默认与默认目标一致，避免把敏感事件误发到未授权群 */
  allowedTargets?: readonly WecomTargetId[];
  /** 为 true 且允许投递 main 时，main 不允许永久关闭；只允许 owner + TOTP 临时静音 */
  critical?: boolean;
}

export const WECOM_EVENT_CATEGORIES: readonly {
  key: WecomEventCategory;
  label: string;
}[] = [
  { key: "business", label: "业务通知" },
  { key: "ba", label: "BA 证书与举报" },
  { key: "approval", label: "审批" },
  { key: "system", label: "系统告警" },
  { key: "audit", label: "安全审计" },
  { key: "ops", label: "运营提醒" },
  { key: "support", label: "客服" },
  { key: "email", label: "邮件" },
];

export const WECOM_EVENTS = [
  {
    key: "contact.message",
    label: "新留言",
    description: "官网留言提交",
    category: "business",
    type: "contact",
    defaultTargets: ["main", "ops"],
  },
  {
    key: "email.received",
    label: "新邮件",
    description: "共享邮箱收到新邮件",
    category: "email",
    type: "ops",
    defaultTargets: ["main", "ops"],
  },
  {
    key: "email.send_failed",
    label: "邮件发送异常",
    description: "邮件最终发送失败或仅部分收件人送达",
    category: "email",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "job.application",
    label: "求职申请",
    description: "招聘职位投递",
    category: "business",
    type: "job",
    defaultTargets: ["jobs"],
  },
  {
    key: "job.pending_reminder",
    label: "招聘待办提醒",
    description: "待处理申请超过 24 小时或今日有面试时提醒",
    category: "business",
    type: "job",
    defaultTargets: ["jobs"],
  },
  {
    key: "spent.application",
    label: "积分申请",
    description: "消费补录/积分申请",
    category: "business",
    type: "points",
    defaultTargets: ["ops"],
  },
  {
    key: "redemption.created",
    label: "兑换申请",
    description: "新的积分兑换申请",
    category: "business",
    type: "redemption",
    defaultTargets: ["ops"],
  },
  {
    key: "ba.complaint",
    label: "BA 打假举报",
    description: "BA 提交的新打假举报，与主站留言一样进入综合管理群与运营群（客服回访）",
    category: "ba",
    type: "ops",
    defaultTargets: ["main", "ops"],
  },
  {
    key: "ba.certificate.pending_review",
    label: "BA 证书待审核",
    description: "新提报或修改后重新提交，等待核发/驳回",
    category: "ba",
    type: "ops",
    defaultTargets: ["main"],
  },
  {
    key: "ba.certificate.issued",
    label: "BA 证书核发",
    description: "BA 证书签发成功",
    category: "ba",
    type: "ops",
    defaultTargets: ["main"],
  },
  {
    key: "ba.certificate.activated",
    label: "BA 证书生效",
    description: "证书在生效日提醒",
    category: "ba",
    type: "ops",
    defaultTargets: ["main"],
  },
  {
    key: "ba.certificate.expiry",
    label: "BA 证书到期",
    description: "30/7/1 天到期与近期已过期汇总",
    category: "ba",
    type: "ops",
    defaultTargets: ["main"],
  },
  {
    key: "ba.certificate.scan_failed",
    label: "BA 证书扫描失败",
    description: "证书扫描链路或 actor 异常",
    category: "ba",
    type: "ops",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "ba.complaint.dead_letter",
    label: "BA 举报通知死信",
    description: "BA 举报通知投递失败进入死信队列",
    category: "ba",
    type: "admin",
    defaultTargets: ["alerts"],
  },
  {
    key: "ba.complaint.dead_letter_scan_failed",
    label: "BA 举报死信扫描失败",
    description: "BA 举报通知死信扫描链路或 actor 异常",
    category: "ba",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "approval.requested",
    label: "新的 Owner 审批",
    description: "提交 Owner 审批申请",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.approved",
    label: "审批已通过",
    description: "审批通过，等待执行",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.executed",
    label: "审批执行成功",
    description: "审批动作执行完成",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.execution_failed",
    label: "审批执行失败",
    description: "审批动作执行失败",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.rejected",
    label: "审批被拒绝",
    description: "Owner 拒绝审批",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.compensation_failed",
    label: "审批补偿失败",
    description: "执行失败后的补偿动作异常",
    category: "approval",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "approval.execution_timeout",
    label: "审批执行超时",
    description: "审批执行租约超时",
    category: "approval",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "approval.expired",
    label: "审批过期",
    description: "审批申请超过有效期",
    category: "approval",
    type: "admin",
    defaultTargets: ["main"],
    critical: true,
  },
  {
    key: "approval.audit_failed",
    label: "审批审计写入失败",
    description: "审批决策/执行审计落库失败，需人工核查",
    category: "approval",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "system.alert_activated",
    label: "系统告警触发",
    description: "系统告警状态由正常变为活跃",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "system.alert_resolved",
    label: "系统告警恢复",
    description: "系统告警状态恢复正常",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
  },
  {
    key: "cron.failure",
    label: "定时任务失败",
    description: "cron/external 触发失败或超时",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "outbox.dead",
    label: "事务通知死信",
    description: "事务通知进入死信队列",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "webhook.drop",
    label: "Webhook 投递放弃",
    description: "子站 Webhook 重试耗尽",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "webhook.backlog",
    label: "Webhook 失败积压",
    description: "Webhook/Backchannel 失败队列积压",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "account_deletion.failed",
    label: "账号注销失败",
    description: "账号注销达到自动重试上限",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "reconciliation.task_failed",
    label: "对账任务异常",
    description: "对账任务本身执行失败",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "reconciliation.issues",
    label: "对账待处理事项",
    description: "对账扫描发现差异",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.export_failed",
    label: "审计导出失败",
    description: "审计导出任务失败",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.retention_result",
    label: "审计保留清理结果",
    description: "审计保留清理完成或失败（默认仅站内）",
    category: "system",
    type: "admin",
    defaultTargets: [],
    allowedTargets: ["alerts"],
  },
  {
    key: "audit.integrity_failed",
    label: "审计链完整性失败",
    description: "审计链完整性校验失败",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "media.deletion_dead",
    label: "媒体删除死信",
    description: "媒体删除任务达到重试上限",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.auth_failure_burst",
    label: "认证连续失败",
    description: "管理员登录/TOTP 连续失败",
    category: "audit",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.high_risk",
    label: "高危操作",
    description: "审计发现高危/严重操作",
    category: "audit",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.pending_backlog",
    label: "审计 PENDING 堆积",
    description: "待完成审计记录堆积（默认仅站内）",
    category: "audit",
    type: "admin",
    defaultTargets: [],
    allowedTargets: ["alerts"],
  },
  {
    key: "audit.anchor_missing",
    label: "审计锚点缺失",
    description: "审计日锚点未按时生成",
    category: "audit",
    type: "admin",
    defaultTargets: ["alerts"],
    critical: true,
  },
  {
    key: "audit.daily_digest",
    label: "审计日报",
    description: "近 24 小时审计摘要（默认综合管理群）",
    category: "audit",
    type: "admin",
    defaultTargets: ["main"],
    allowedTargets: ["main", "alerts"],
  },
  {
    key: "audit.retention_eligible",
    label: "审计到期提醒",
    description: "存在超过保留期的审计记录（默认仅站内）",
    category: "audit",
    type: "admin",
    defaultTargets: [],
    allowedTargets: ["alerts"],
  },
  {
    key: "redemption.expiry_reminder",
    label: "兑换临期提醒",
    description: "T-7/T-1 兑换待履约提醒",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "redemption.auto_cancelled",
    label: "兑换自动取消",
    description: "兑换超时自动取消结果",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "spent.import_stale",
    label: "消费导入超时",
    description: "消费补录导入批次超时",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "spent.order_conflicts",
    label: "消费订单冲突",
    description: "消费订单跨来源冲突",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "redemption.after_sales_aging",
    label: "售后待办超时",
    description: "兑换售后待办老化",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "gift.low_stock",
    label: "礼品库存预警",
    description: "兑换礼品库存偏低",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "ops.daily_digest",
    label: "运营日报",
    description: "每日运营数据摘要",
    category: "ops",
    type: "ops",
    defaultTargets: ["main", "ops"],
  },
  {
    key: "advisor.health",
    label: "测肤子站健康告警",
    description: "测肤子站健康/预算/熔断异常",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
  },
  {
    key: "advisor.auth_failed",
    label: "测肤内部鉴权失败",
    description: "主站访问测肤子站内部接口鉴权失败（UNAUTHORIZED）",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
  },
  {
    key: "advisor.product_sync_failed",
    label: "测肤产品同步失败",
    description: "主站向测肤子站同步产品快照失败",
    category: "system",
    type: "admin",
    defaultTargets: ["alerts"],
  },
  {
    key: "nickname.blocked",
    label: "昵称违规拦截",
    description: "用户昵称命中违禁规则",
    category: "ops",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "support.handoff",
    label: "客服转人工",
    description: "用户请求转人工客服",
    category: "support",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "support.sla",
    label: "客服 SLA 告警",
    description: "待人工超时或已接待会话长时间未读",
    category: "support",
    type: "ops",
    defaultTargets: ["ops"],
  },
  {
    key: "support.csat",
    label: "客服低分评价",
    description: "用户对人工客服给出低分评价",
    category: "support",
    type: "ops",
    defaultTargets: ["ops"],
  },
] as const satisfies readonly WecomEventDefinition[];

export type WecomEventKey = (typeof WECOM_EVENTS)[number]["key"];

export const WECOM_EVENT_BY_KEY = Object.fromEntries(
  WECOM_EVENTS.map((event) => [event.key, event])
) as unknown as Record<WecomEventKey, WecomEventDefinition>;

export function isWecomEventKey(value: string): value is WecomEventKey {
  return Object.prototype.hasOwnProperty.call(WECOM_EVENT_BY_KEY, value);
}

export function getWecomEventDefinition(key: string): WecomEventDefinition | null {
  return isWecomEventKey(key) ? WECOM_EVENT_BY_KEY[key] : null;
}

export function getWecomEventAllowedTargets(event: WecomEventDefinition): readonly WecomTargetId[] {
  return event.allowedTargets ?? event.defaultTargets;
}

export type WecomRouteSource = "default" | "override" | "muted" | "unconfigured";

export interface WecomEventTargetState {
  target: WecomTargetId;
  allowed: boolean;
  defaultEnabled: boolean;
  configured: boolean;
  enabled: boolean;
  mutedUntil: string | null;
  source: WecomRouteSource;
}

export interface WecomEventState {
  key: WecomEventKey;
  label: string;
  description?: string;
  category: WecomEventCategory;
  type: WecomNotificationType;
  critical: boolean;
  targets: WecomEventTargetState[];
}
