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
  product: { findMany: vi.fn(), count: vi.fn() },
  user: { count: vi.fn() },
  adminApprovalRequest: { count: vi.fn() },
  supportMessage: { count: vi.fn() },
  supportConversation: { aggregate: vi.fn() },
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

  it("运营日报：综合管理群发关键指标，运营群发完整明细", async () => {
    const oldest = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
    prismaMock.contactMessage.count.mockResolvedValue(5);
    prismaMock.jobApplication.count.mockResolvedValue(3);
    prismaMock.spentAdjustmentApplication.count.mockResolvedValue(2);
    prismaMock.pointRedemption.count.mockResolvedValue(1);
    prismaMock.user.count.mockResolvedValue(4);
    prismaMock.adminApprovalRequest.count.mockResolvedValue(2);
    prismaMock.product.count.mockResolvedValue(1);
    prismaMock.supportMessage.count.mockResolvedValue(6);
    prismaMock.supportConversation.aggregate.mockResolvedValue({
      _count: 1,
      _min: { lastMessageAt: oldest, handoffRequestedAt: oldest, lastUserMessageAt: oldest },
    });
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
      _sum: { amountClaimed: 5000, reviewAmount: 2000 },
      _min: { createdAt: oldest },
    });
    prismaMock.pointRedemption.aggregate.mockResolvedValue({
      _count: 2,
      _sum: { points: 300, refundedPoints: 100 },
      _min: { createdAt: oldest },
    });

    await sendOpsDailyDigest(NOW);

    const calls = notifyMock.mock.calls.map((call) => call[0]);
    const main = calls.find((item) => item.ruleKey.includes(":main:"));
    const ops = calls.find((item) => item.ruleKey.includes(":ops:"));

    expect(calls).toHaveLength(2);
    expect(main).toMatchObject({
      eventKey: "ops.daily_digest",
      type: "ops",
      targetAllowlist: ["main"],
    });
    expect(main.title).toContain("运营日报");
    const mainContent = main.lines.join("\n");
    expect(mainContent).toContain("新增用户：4");
    expect(mainContent).toContain("招聘：新增 3");
    expect(mainContent).toContain("待处理 2");
    expect(mainContent).toContain("超 3 天未处理 3");
    expect(mainContent).toContain("消费补录通过：3 笔 / ¥2,000");
    expect(mainContent).toContain("兑换履约：2 笔 / 300 积分");
    expect(mainContent).toContain("售后退分：2 笔 / 100 积分");
    expect(mainContent).toContain("客服回复：6 条");
    expect(mainContent).toContain("待人工：1 个");
    expect(mainContent).toContain("已接待未读：1 个");
    expect(mainContent).toContain("审批待处理：2 笔");
    expect(mainContent).toContain("礼品低库存：1 个");
    expect(mainContent).toContain("/admin/approvals");

    expect(ops).toMatchObject({
      eventKey: "ops.daily_digest",
      type: "ops",
      targetAllowlist: ["ops"],
    });
    expect(ops.title).toContain("运营日报");
    const opsContent = ops.lines.join("\n");
    expect(opsContent).toContain("留言：5");
    expect(opsContent).toContain("消费补录申请：2");
    expect(opsContent).toContain("兑换申请：1");
    expect(opsContent).toContain("客服回复：6 条");
    expect(opsContent).toContain("申报 ¥5,000");
    expect(opsContent).toContain("留言未读 >24h：5");
    expect(opsContent).toContain("[登录中台](https://nihplod.cn/admin-login)");
    expect(opsContent.match(/\]\(/g)).toHaveLength(1);
    expect(opsContent).not.toContain("/admin/messages");
    for (const forbidden of ["招聘", "简历", "审批", "BA", "证书", "举报"]) {
      expect(opsContent).not.toContain(forbidden);
    }
  });

  it("cron 延迟跨过 0 点时回退统计前一天全天", async () => {
    prismaMock.contactMessage.count.mockResolvedValue(0);
    prismaMock.jobApplication.count.mockResolvedValue(0);
    prismaMock.spentAdjustmentApplication.count.mockResolvedValue(0);
    prismaMock.pointRedemption.count.mockResolvedValue(0);
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.adminApprovalRequest.count.mockResolvedValue(0);
    prismaMock.product.count.mockResolvedValue(0);
    prismaMock.supportMessage.count.mockResolvedValue(0);
    prismaMock.supportConversation.aggregate.mockResolvedValue({
      _count: 0,
      _min: { lastMessageAt: null },
    });
    prismaMock.contactMessage.aggregate.mockResolvedValue({ _count: 0, _min: { createdAt: null } });
    prismaMock.jobApplication.aggregate.mockResolvedValue({ _count: 0, _min: { createdAt: null } });
    prismaMock.spentAdjustmentApplication.aggregate.mockResolvedValue({
      _count: 0,
      _sum: { amountClaimed: 0, reviewAmount: 0 },
      _min: { createdAt: null },
    });
    prismaMock.pointRedemption.aggregate.mockResolvedValue({
      _count: 0,
      _sum: { points: 0, refundedPoints: 0 },
      _min: { createdAt: null },
    });

    // UTC 2026-10-28 16:10 = UTC+8 2026-10-29 00:10
    await sendOpsDailyDigest(new Date("2026-10-28T16:10:00Z"));

    const calls = notifyMock.mock.calls.map((call) => call[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0].ruleKey).toContain("2026-10-28");
    expect(calls[0].title).toContain("2026-10-28");
    expect(calls[0].lines.join("\n")).not.toContain("招聘：");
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
