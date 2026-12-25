import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getRedemptionFulfillableAt,
  getRedemptionProtectionView,
  REDEMPTION_FULFILL_PROTECTION_DAYS,
} from "@/lib/redemption-protection";

describe("redemption fulfillment protection", () => {
  const createdAt = new Date("2026-11-01T08:00:00.000Z");

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("默认不设发货前等待期，兑换后即可履约", () => {
    expect(REDEMPTION_FULFILL_PROTECTION_DAYS).toBe(0);
    expect(getRedemptionFulfillableAt(createdAt).toISOString()).toBe(createdAt.toISOString());
    expect(getRedemptionProtectionView(createdAt, createdAt).protectionActive).toBe(false);
  });

  it("若显式配置保护期天数，则按配置时间延迟履约", () => {
    vi.stubEnv("REDEMPTION_FULFILL_PROTECTION_DAYS", "2");
    const deadline = getRedemptionFulfillableAt(createdAt);
    expect(deadline.toISOString()).toBe("2026-11-03T08:00:00.000Z");
    expect(
      getRedemptionProtectionView(createdAt, new Date(deadline.getTime() - 1)).protectionActive
    ).toBe(true);
    expect(getRedemptionProtectionView(createdAt, deadline).protectionActive).toBe(false);
  });
});
