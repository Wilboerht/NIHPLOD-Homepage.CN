/**
 * 运营告警测试：兑换临期、自动取消结果、运营日报、库存与售后。
 * 投递/冷却/历史由 alert-notify 单测覆盖，这里只验证业务告警的触发与内容。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const prismaMock = vi.hoisted(() => ({
  contactMessage: { count: vi.fn(), aggregate: vi.fn() },
  jobApplication: { count: vi.fn(), aggregate: vi.fn() },
  spentAdjustmentApplication: { count: vi.fn(), aggregate: vi.fn() },
  pointRedemption: { count: vi.fn(), aggregate: vi.fn(), findMany: vi.fn() },
  product: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: notifyMock,
}));

import {
  notifyRedemptionAutoCancelled,
  sendAfterSalesAgingAlert,
  sendGiftLowStockAlert,
  sendOpsDailyDigest,
  sendRedemptionExpiryReminders,
} from "@/lib/ops-alert";

const NOW = new Date("2026-10-28T01:10:00Z");

function lastNotification() {
  return notifyMock.mock.calls.at(-1)?.[0] as {
    ruleKey: string;
    type: string;
    title: string;
    lines: string[];
  };
}

describe("ops-alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("T-7 无临期时不跳过 T-1 提醒", async () => {
    prismaMock.pointRedemption.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "rd-1",
        productName: "面霜小样",
        points: 100,
        createdAt: new Date(NOW.getTime() - 29 * 24 * 60 * 60 * 1000),
        user: { nickname: null, phone: "13800138000" },
      },
    ]);
    prismaMock.pointRedemption.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    await sendRedemptionExpiryReminders(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("ops");
    expect(payload.title).toContain("T-1");
    const content = payload.lines.join("\n");
    expect(content).toContain("面霜小样");
    expect(content).toContain("138****8000");
  });

  it("自动取消结果发送运营告警", async () => {
    notifyRedemptionAutoCancelled({
      scanned: 3,
      cancelled: 2,
      skipped: 1,
      failed: 0,
      refundedPoints: 500,
    });

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("ops");
    expect(payload.title).toBe("兑换超时自动取消");
    const content = payload.lines.join("\n");
    expect(content).toContain("已取消：2 笔");
    expect(content).toContain("退还积分：500");
  });

  it("运营日报汇总新增、待办、积压与库存", async () => {
    const oldest = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
    prismaMock.contactMessage.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    prismaMock.jobApplication.count.mockResolvedValueOnce(3).mockResolvedValueOnce(1);
    prismaMock.spentAdjustmentApplication.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    prismaMock.pointRedemption.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    prismaMock.contactMessage.aggregate.mockResolvedValue({
      _count: 4,
      _min: { createdAt: oldest },
    });
    prismaMock.jobApplication.aggregate.mockResolvedValue({
      _count: 2,
      _min: { createdAt: oldest },
    });
    prismaMock.spentAdjustmentApplication.aggregate.mockResolvedValue({
      _count: 3,
      _sum: { amountClaimed: 5000 },
      _min: { createdAt: oldest },
    });
    prismaMock.pointRedemption.aggregate.mockResolvedValue({
      _count: 2,
      _min: { createdAt: oldest },
    });

    await sendOpsDailyDigest(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("ops");
    expect(payload.title).toContain("运营日报");
    const content = payload.lines.join("\n");
    expect(content).toContain("留言：5");
    expect(content).toContain("简历：3");
    expect(content).toContain("积分申请：2");
    expect(content).toContain("兑换申请：1");
    expect(content).toContain("申报 ¥5000");
    expect(content).toContain("留言未读 >24h：2");
    expect(content).not.toContain("礼品库存");
  });

  it("礼品低库存单独预警，且无低库存时不发送", async () => {
    prismaMock.product.findMany.mockResolvedValueOnce([
      { name: "面霜小样", redeemStock: 0 },
      { name: "精华小样", redeemStock: 1 },
    ]);

    await sendGiftLowStockAlert(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("ops");
    expect(payload.title).toBe("礼品库存预警（≤2）");
    const content = payload.lines.join("\n");
    expect(content).toContain("面霜小样：剩余 0");
    expect(content).toContain("精华小样：剩余 1");
    expect(content).not.toContain("无低库存礼品");

    notifyMock.mockClear();
    prismaMock.product.findMany.mockResolvedValueOnce([]);
    await sendGiftLowStockAlert(NOW);
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("售后待办超时发送运营告警", async () => {
    prismaMock.pointRedemption.findMany.mockImplementation(
      async ({ where }: { where: { status: string } }) =>
        where.status === "AFTER_SALES_REQUESTED"
          ? [
              {
                id: "rd-1",
                productName: "面霜小样",
                points: 100,
                afterSalesRequestedAt: new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000),
                user: { nickname: null, phone: "13800138000" },
              },
            ]
          : []
    );
    prismaMock.pointRedemption.count.mockImplementation(
      async ({ where }: { where: { status: string } }) =>
        where.status === "AFTER_SALES_REQUESTED" ? 1 : 0
    );

    await sendAfterSalesAgingAlert(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("ops");
    expect(payload.title).toBe("兑换售后待办超时");
    const content = payload.lines.join("\n");
    expect(content).toContain("待审核 >3 天：1 笔");
    expect(content).toContain("面霜小样");
    expect(content).toContain("138****8000");
  });
});
