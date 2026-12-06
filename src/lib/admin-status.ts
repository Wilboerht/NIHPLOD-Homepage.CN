import type { BadgeVariant } from "@/components/ui/Badge";

export interface StatusMeta {
  label: string;
  variant: BadgeVariant;
}

type StatusDomainMap = Record<string, StatusMeta>;

/**
 * 管理端状态展示单一事实源。
 * 页面禁止再维护状态到颜色的映射；新增状态时只改这里。
 */
const STATUS_DOMAINS = {
  approval: {
    PENDING: { label: "待审批", variant: "warning" },
    APPROVED: { label: "已通过待执行", variant: "primary" },
    EXECUTING: { label: "执行中", variant: "primary" },
    EXECUTED: { label: "已执行", variant: "success" },
    REJECTED: { label: "已拒绝", variant: "danger" },
    CANCELLED: { label: "已撤销", variant: "secondary" },
    EXPIRED: { label: "已过期", variant: "secondary" },
    EXECUTION_FAILED: { label: "执行失败", variant: "danger" },
    STALE: { label: "目标已变更", variant: "warning" },
  },
  notification: {
    PENDING: { label: "待发送", variant: "warning" },
    SENDING: { label: "发送中", variant: "primary" },
    SENT: { label: "已发送", variant: "success" },
    DEAD: { label: "死信", variant: "danger" },
    SKIPPED: { label: "已跳过", variant: "secondary" },
  },
  cronRun: {
    RUNNING: { label: "运行中", variant: "primary" },
    SUCCESS: { label: "成功", variant: "success" },
    FAILED: { label: "失败", variant: "danger" },
    TIMEOUT: { label: "超时", variant: "danger" },
    SKIPPED: { label: "已跳过", variant: "secondary" },
  },
  accountDeletion: {
    FAILED: { label: "失败", variant: "danger" },
    PENDING: { label: "冷静期", variant: "warning" },
    RUNNING: { label: "执行中", variant: "info" },
    COMPLETED: { label: "已完成", variant: "success" },
    CANCELLED: { label: "已撤销", variant: "neutral" },
  },
  redemption: {
    PENDING: { label: "待履约", variant: "warning" },
    FULFILLED: { label: "已履约", variant: "success" },
    COMPLETED: { label: "已完成", variant: "success" },
    CANCELLED: { label: "已取消", variant: "neutral" },
    AFTER_SALES_REQUESTED: { label: "售后待审核", variant: "warning" },
    AFTER_SALES_APPROVED: { label: "售后待寄回", variant: "info" },
    AFTER_SALES_REJECTED: { label: "售后已驳回", variant: "danger" },
    RETURNING: { label: "退货中", variant: "info" },
    RETURNED: { label: "待退款", variant: "info" },
    REFUNDED: { label: "已退款", variant: "success" },
    AFTER_SALES_CLOSED: { label: "售后已关闭", variant: "neutral" },
  },
  /** 积分兑换履约列表/时间线的业务口径（与 redemption 的“已发货”文案一致） */
  redemptionFulfillment: {
    PENDING: { label: "待履约", variant: "warning" },
    FULFILLED: { label: "已发货", variant: "success" },
    COMPLETED: { label: "已完成", variant: "success" },
    CANCELLED: { label: "已取消", variant: "neutral" },
    AFTER_SALES_REQUESTED: { label: "售后待审核", variant: "warning" },
    AFTER_SALES_APPROVED: { label: "售后待寄回", variant: "info" },
    AFTER_SALES_REJECTED: { label: "售后已驳回", variant: "danger" },
    RETURNING: { label: "退货中", variant: "info" },
    RETURNED: { label: "待退款", variant: "info" },
    REFUNDED: { label: "已退款", variant: "success" },
    AFTER_SALES_CLOSED: { label: "售后已关闭", variant: "neutral" },
  },
  redemptionAfterSales: {
    AFTER_SALES_REQUESTED: { label: "待审核", variant: "warning" },
    AFTER_SALES_APPROVED: { label: "待寄回", variant: "info" },
    RETURNING: { label: "退货中", variant: "info" },
    RETURNED: { label: "待退款", variant: "info" },
    AFTER_SALES_REJECTED: { label: "已驳回", variant: "danger" },
    AFTER_SALES_CLOSED: { label: "已关闭", variant: "neutral" },
    REFUNDED: { label: "已退款", variant: "success" },
  },
  spentApplication: {
    PENDING: { label: "待审核", variant: "warning" },
    APPROVED: { label: "已通过", variant: "success" },
    REJECTED: { label: "已驳回", variant: "danger" },
  },
  userStatus: {
    ACTIVE: { label: "正常", variant: "success" },
    SUSPENDED: { label: "冻结", variant: "warning" },
    BANNED: { label: "封禁", variant: "danger" },
    DELETED: { label: "已注销", variant: "secondary" },
  },
  membershipLevel: {
    REGULAR: { label: "普通会员", variant: "secondary" },
    SILVER: { label: "银卡会员", variant: "default" },
    GOLD: { label: "金卡会员", variant: "warning" },
    DIAMOND: { label: "钻石卡会员", variant: "primary" },
  },
  application: {
    pending: { label: "待处理", variant: "warning" },
    reviewed: { label: "初筛通过", variant: "primary" },
    interview_scheduled: { label: "待面试", variant: "warning" },
    interviewed: { label: "已面试", variant: "default" },
    offer: { label: "Offer", variant: "primary" },
    rejected: { label: "已拒绝", variant: "danger" },
    hired: { label: "已录用", variant: "success" },
    withdrawn: { label: "已放弃", variant: "secondary" },
  },
  auditOutcome: {
    SUCCESS: { label: "成功", variant: "success" },
    FAILURE: { label: "失败", variant: "danger" },
    PENDING: { label: "进行中", variant: "warning" },
    PARTIAL: { label: "部分成功", variant: "primary" },
  },
  auditRisk: {
    LOW: { label: "低", variant: "secondary" },
    MEDIUM: { label: "中", variant: "warning" },
    HIGH: { label: "高", variant: "danger" },
    CRITICAL: { label: "严重", variant: "danger" },
  },
  baComplaint: {
    PENDING: { label: "待处理", variant: "warning" },
    INVESTIGATING: { label: "调查中", variant: "info" },
    RESOLVED: { label: "已解决", variant: "success" },
    REJECTED: { label: "已驳回", variant: "danger" },
  },
  baCertificate: {
    PENDING: { label: "待审核", variant: "warning" },
    ISSUED: { label: "已签发", variant: "success" },
    UPCOMING: { label: "待生效", variant: "warning" },
    EXPIRED: { label: "已过期", variant: "secondary" },
    REVOKED: { label: "已吊销", variant: "danger" },
    REJECTED: { label: "已拒绝", variant: "danger" },
  },
  auditRetentionJob: {
    PENDING: { label: "待执行", variant: "warning" },
    RUNNING: { label: "执行中", variant: "primary" },
    SUCCEEDED: { label: "已完成", variant: "success" },
    FAILED: { label: "失败", variant: "danger" },
    EXPIRED: { label: "已过期", variant: "secondary" },
    CANCELLED: { label: "已取消", variant: "secondary" },
  },
  legalHold: {
    ACTIVE: { label: "生效中", variant: "danger" },
    EXPIRED: { label: "已过期", variant: "warning" },
    RELEASED: { label: "已解除", variant: "secondary" },
  },
  spentImportRow: {
    PENDING: { label: "处理中断", variant: "secondary" },
    SUCCESS: { label: "成功", variant: "success" },
    DUPLICATE: { label: "重复跳过", variant: "warning" },
    ERROR: { label: "失败", variant: "danger" },
  },
} satisfies Record<string, StatusDomainMap>;

export type StatusDomain = keyof typeof STATUS_DOMAINS;

export function getStatusMeta(domain: StatusDomain, status: string | null | undefined): StatusMeta {
  const map = STATUS_DOMAINS[domain] as StatusDomainMap;
  if (status && map[status]) return map[status];
  return { label: status || "—", variant: "secondary" };
}

export function getStatusVariant(
  domain: StatusDomain,
  status: string | null | undefined
): BadgeVariant {
  return getStatusMeta(domain, status).variant;
}

export function getStatusLabel(domain: StatusDomain, status: string | null | undefined): string {
  return getStatusMeta(domain, status).label;
}
