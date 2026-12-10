import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: queryMock },
  default: { $queryRaw: queryMock },
}));

import {
  assertDirectPointsLimit,
  assertDirectRefundLimit,
  DirectMoneyLimitExceededError,
} from "../admin-direct-limits";

describe("admin direct money limits", () => {
  const originalPointsCap = process.env.ADMIN_DIRECT_POINTS_DAILY_CAP;
  const originalRefundCap = process.env.ADMIN_DIRECT_REFUND_DAILY_CAP;

  beforeEach(() => {
    vi.clearAllMocks();
    queryMock.mockResolvedValue([{ total: BigInt(4000) }]);
  });

  afterEach(() => {
    if (originalPointsCap === undefined) delete process.env.ADMIN_DIRECT_POINTS_DAILY_CAP;
    else process.env.ADMIN_DIRECT_POINTS_DAILY_CAP = originalPointsCap;
    if (originalRefundCap === undefined) delete process.env.ADMIN_DIRECT_REFUND_DAILY_CAP;
    else process.env.ADMIN_DIRECT_REFUND_DAILY_CAP = originalRefundCap;
  });

  it("积分直连：累计未超上限时放行", async () => {
    await expect(assertDirectPointsLimit("admin-1", 999)).resolves.toBeUndefined();
  });

  it("积分直连：累计超过上限时拒绝", async () => {
    await expect(assertDirectPointsLimit("admin-1", 1001)).rejects.toBeInstanceOf(
      DirectMoneyLimitExceededError
    );
  });

  it("退分直连：扣减方向也按绝对值累计", async () => {
    await expect(assertDirectRefundLimit("admin-1", 1001)).rejects.toBeInstanceOf(
      DirectMoneyLimitExceededError
    );
    expect(queryMock).toHaveBeenCalledTimes(2);
  });

  it("支持环境变量覆盖上限", async () => {
    process.env.ADMIN_DIRECT_POINTS_DAILY_CAP = "100";
    await expect(assertDirectPointsLimit("admin-1", 101)).rejects.toMatchObject({
      code: "DIRECT_LIMIT_EXCEEDED",
      cap: 100,
    });
  });
});
