import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: queryMock },
  default: { $queryRaw: queryMock },
}));

import {
  assertDirectPointsLimit,
  assertDirectRefundLimit,
  consumeDirectLimitTx,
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

  it("事务内消费额度：计数器不存在时按审计汇总初始化", async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValueOnce([{ total: BigInt(4000) }]),
      adminDirectLimitCounter: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
      },
    };
    await consumeDirectLimitTx(tx as never, {
      adminId: "admin-1",
      kind: "points",
      amount: 500,
    });
    expect(tx.adminDirectLimitCounter.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ adminId: "admin-1", kind: "points", used: 4000 }),
    });
    expect(tx.adminDirectLimitCounter.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { used: { increment: 500 } } })
    );
  });

  it("事务内消费额度：已用 + 本次超过上限时拒绝", async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn().mockResolvedValueOnce([]),
      adminDirectLimitCounter: {
        findUnique: vi.fn().mockResolvedValue({ id: "counter-1", used: 4000 }),
        create: vi.fn(),
        update: vi.fn(),
      },
    };
    await expect(
      consumeDirectLimitTx(tx as never, {
        adminId: "admin-1",
        kind: "points",
        amount: 1001,
      })
    ).rejects.toBeInstanceOf(DirectMoneyLimitExceededError);
    expect(tx.adminDirectLimitCounter.update).not.toHaveBeenCalled();
  });

  it("支持环境变量覆盖上限", async () => {
    process.env.ADMIN_DIRECT_POINTS_DAILY_CAP = "100";
    await expect(assertDirectPointsLimit("admin-1", 101)).rejects.toMatchObject({
      code: "DIRECT_LIMIT_EXCEEDED",
      cap: 100,
    });
  });
});
