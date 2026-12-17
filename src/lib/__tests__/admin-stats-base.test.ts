import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  aggregate: vi.fn(),
  findMany: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const model = {
    count: mocks.count,
    aggregate: mocks.aggregate,
    findMany: mocks.findMany,
  };
  const prisma = {
    product: model,
    category: model,
    user: model,
    contactMessage: model,
    spentAdjustmentApplication: model,
    pointRedemption: model,
    jobApplication: model,
    accountDeletionRequest: model,
    webhookDeliveryFailure: model,
    backchannelLogoutFailure: model,
    cronTaskRun: model,
    $queryRaw: mocks.queryRaw,
  };
  return { prisma, default: prisma };
});

import { collectAdminBaseSnapshot } from "@/lib/admin-stats-base";

describe("仪表盘基础统计聚合", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00.000Z"));
    mocks.count.mockResolvedValue(1);
    mocks.aggregate.mockResolvedValue({
      _count: 1,
      _min: { createdAt: null, afterSalesRequestedAt: null },
      _sum: { amountClaimed: 0 },
    });
    mocks.queryRaw.mockResolvedValue([{ day: "2026-12-17", count: 2 }]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("近 7 日趋势在数据库按日聚合，不逐行读取业务记录", async () => {
    const result = await collectAdminBaseSnapshot();

    expect(mocks.queryRaw).toHaveBeenCalledTimes(4);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(result.userTrendValues.at(-1)).toBe(2);
    expect(result.messageTrendValues.at(-1)).toBe(2);
    expect(result.spentTrendValues.at(-1)).toBe(2);
    expect(result.redemptionTrendValues.at(-1)).toBe(2);
  });
});
