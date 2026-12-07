/**
 * 兑换状态展示文案（共享常量，避免导出/管理端/用户端各自维护导致漂移）。
 */
export const REDEMPTION_STATUS_LABELS: Record<string, string> = {
  PENDING: "待发货",
  FULFILLED: "已发货",
  COMPLETED: "已完成",
  AFTER_SALES_REQUESTED: "售后待审核",
  AFTER_SALES_APPROVED: "售后待寄回",
  AFTER_SALES_REJECTED: "售后已驳回",
  RETURNING: "退货中",
  RETURNED: "退货已签收",
  REFUNDED: "已退款",
  AFTER_SALES_CLOSED: "售后已关闭",
  CANCELLED: "已取消",
};

export function redemptionStatusLabel(status: string): string {
  return REDEMPTION_STATUS_LABELS[status] ?? status;
}

/**
 * 全部售后状态：售后页 tab 与「仅有售后权限」角色的可读范围。
 * 注意：与 redemption-state-machine 的 ACTIVE_AFTER_SALES_STATUSES 语义不同，
 * 后者用于判断用户是否已有进行中的售后（含待寄回）。
 */
export const AFTER_SALES_STATUSES = [
  "AFTER_SALES_REQUESTED",
  "AFTER_SALES_APPROVED",
  "RETURNING",
  "RETURNED",
  "REFUNDED",
  "AFTER_SALES_REJECTED",
  "AFTER_SALES_CLOSED",
] as const;

/** 处理中售后：侧边栏红点、仪表盘待办与售后页「处理中」tab 的统一口径。 */
export const AFTER_SALES_QUEUE_STATUSES = [
  "AFTER_SALES_REQUESTED",
  "RETURNING",
  "RETURNED",
] as const;

const AFTER_SALES_STATUS_SET = new Set<string>(AFTER_SALES_STATUSES);

export function isAfterSalesStatus(status: string): boolean {
  return AFTER_SALES_STATUS_SET.has(status);
}
