/**
 * 兑换履约保护期。
 *
 * 默认 0 天：兑换成功后即可立即安排履约/发货，不再设置发货前等待期。
 * 如未来业务需要临时延长，可通过 REDEMPTION_FULFILL_PROTECTION_DAYS 配置（>=0 的整数天数）。
 */
const DEFAULT_FULFILL_PROTECTION_DAYS = 0;

/** 默认履约保护天数（测试/文档引用；运行时可通过环境变量覆盖）。 */
export const REDEMPTION_FULFILL_PROTECTION_DAYS = DEFAULT_FULFILL_PROTECTION_DAYS;

export function getRedemptionProtectionDays(): number {
  const rawEnv = process.env.REDEMPTION_FULFILL_PROTECTION_DAYS;
  if (rawEnv === undefined || rawEnv.trim() === "") return DEFAULT_FULFILL_PROTECTION_DAYS;
  const raw = Number(rawEnv);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : DEFAULT_FULFILL_PROTECTION_DAYS;
}

export function getRedemptionFulfillableAt(createdAt: Date | string): Date {
  const start = createdAt instanceof Date ? createdAt : new Date(createdAt);
  return new Date(start.getTime() + getRedemptionProtectionDays() * 24 * 60 * 60 * 1000);
}

export function getRedemptionProtectionView(createdAt: Date, now = new Date()) {
  const fulfillableAt = getRedemptionFulfillableAt(createdAt);
  return {
    protectionDays: getRedemptionProtectionDays(),
    fulfillableAt: fulfillableAt.toISOString(),
    protectionActive: fulfillableAt.getTime() > now.getTime(),
  };
}
