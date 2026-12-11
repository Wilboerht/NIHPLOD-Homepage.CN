/**
 * 告警基础设施测试：冷却去重、异步发送、站内历史、失败释放与 Outbox 入队。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const prismaMock = vi.hoisted(() => {
  const state = new Map<string, { lastSentAt: Date; lastCount: number }>();
  return {
    state,
    $queryRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [ruleKey, lastSentAt, lastCount, , cutoff] = values as [
        string,
        Date,
        number,
        Date,
        Date,
      ];
      const row = state.get(ruleKey);
      if (row && row.lastSentAt.getTime() > cutoff.getTime()) {
        return [];
      }
      state.set(ruleKey, { lastSentAt, lastCount });
      return [{ lastSentAt }];
    }),
    auditAlertState: {
      deleteMany: vi.fn(async ({ where }: { where: { ruleKey: string; lastSentAt: Date } }) => {
        const row = state.get(where.ruleKey);
        if (row && row.lastSentAt.getTime() === where.lastSentAt.getTime()) {
          state.delete(where.ruleKey);
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const deliverMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wecom-delivery", () => ({
  deliverWecomNotification: deliverMock,
}));

const recordSentMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const recordFailureMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-audit", () => ({
  recordAlertSent: recordSentMock,
  recordAlertDeliveryFailure: recordFailureMock,
}));

import {
  claimAlert,
  notifyOperationalEvent,
  notifyWithCooldown,
  sendAlert,
} from "@/lib/alert-notify";

function delivery(
  overrides: Partial<{
    status: "sent" | "queued" | "failed" | "suppressed";
    sent: ("main" | "ops" | "jobs" | "alerts")[];
    queued: ("main" | "ops" | "jobs" | "alerts")[];
    failed: { target: "main" | "ops" | "jobs" | "alerts" | "none"; error: string }[];
    suppressed: ("main" | "ops" | "jobs" | "alerts")[];
  }> = {}
) {
  return {
    status: "sent" as const,
    configured: true,
    sent: ["main" as const],
    queued: [],
    failed: [],
    suppressed: [],
    ...overrides,
  };
}

describe("alert-notify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.state.clear();
    deliverMock.mockResolvedValue(delivery());
    recordSentMock.mockResolvedValue(undefined);
  });

  it("冷却期内同一 ruleKey 只 claim 成功一次", async () => {
    const now = new Date("2026-10-28T00:00:00Z");
    expect(await claimAlert("test-key", 1, 60_000, now)).toBe(true);
    expect(await claimAlert("test-key", 1, 60_000, new Date(now.getTime() + 30_000))).toBe(false);
    expect(await claimAlert("test-key", 1, 60_000, new Date(now.getTime() + 61_000))).toBe(true);
  });

  it("notifyWithCooldown 首次发送，冷却期内不重复发送", async () => {
    notifyWithCooldown({
      eventKey: "cron.failure",
      ruleKey: "cron-failure:test",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await vi.waitFor(() => expect(deliverMock).toHaveBeenCalledTimes(1));
    expect(deliverMock.mock.calls[0][0]).toMatchObject({
      type: "admin",
      eventType: "alert_notification",
      aggregateType: "alert",
      aggregateId: "cron-failure:test",
    });
    expect(deliverMock.mock.calls[0][0].content).toContain("## 定时任务失败");

    notifyWithCooldown({
      eventKey: "cron.failure",
      ruleKey: "cron-failure:test",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deliverMock).toHaveBeenCalledTimes(1);
  });

  it("透传 targetAllowlist，支持同一事件给不同群发送差异化内容", async () => {
    notifyWithCooldown({
      eventKey: "ops.daily_digest",
      ruleKey: "ops-digest:main:test",
      count: 1,
      cooldownMs: 60_000,
      type: "ops",
      title: "运营日报",
      lines: ["- 关键指标"],
      targetAllowlist: ["main"],
    });

    await vi.waitFor(() => expect(deliverMock).toHaveBeenCalledTimes(1));
    expect(deliverMock.mock.calls[0][0]).toMatchObject({
      eventKey: "ops.daily_digest",
      targetAllowlist: ["main"],
    });
  });

  it("发送成功时写入站内告警历史，不写失败审计", async () => {
    notifyWithCooldown({
      eventKey: "cron.failure",
      ruleKey: "cron-failure:audit-ok",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await vi.waitFor(() => expect(recordSentMock).toHaveBeenCalledTimes(1));
    expect(recordSentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "定时任务失败",
        ruleKey: "cron-failure:audit-ok",
        delivery: "sent",
        targets: ["main"],
      })
    );
    expect(recordFailureMock).not.toHaveBeenCalled();
  });

  it("部分目标入队时记录 queued 并保留冷却", async () => {
    deliverMock.mockResolvedValue(delivery({ status: "queued", sent: ["main"], queued: ["ops"] }));

    notifyWithCooldown({
      eventKey: "redemption.auto_cancelled",
      ruleKey: "queued-alert",
      count: 1,
      cooldownMs: 60_000,
      type: "ops",
      title: "运营告警",
      lines: ["- test"],
    });

    await vi.waitFor(() =>
      expect(recordSentMock).toHaveBeenCalledWith(
        expect.objectContaining({ delivery: "queued", ruleKey: "queued-alert" })
      )
    );
    expect(recordFailureMock).not.toHaveBeenCalled();
    expect(prismaMock.auditAlertState.deleteMany).not.toHaveBeenCalled();
  });

  it("完全失败时写失败审计并释放冷却，下一轮可重试", async () => {
    deliverMock.mockResolvedValue(
      delivery({
        status: "failed",
        sent: [],
        failed: [{ target: "none", error: "WECOM webhook not configured" }],
      })
    );

    notifyWithCooldown({
      eventKey: "cron.failure",
      ruleKey: "retry-after-failure",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "通知失败",
      lines: ["- test"],
    });

    await vi.waitFor(() => expect(prismaMock.auditAlertState.deleteMany).toHaveBeenCalled());
    expect(recordSentMock).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: "failed", ruleKey: "retry-after-failure" })
    );
    expect(recordFailureMock).toHaveBeenCalledWith(
      "通知失败",
      "admin",
      expect.stringContaining("WECOM webhook not configured"),
      "retry-after-failure"
    );

    deliverMock.mockResolvedValue(delivery());
    notifyWithCooldown({
      eventKey: "cron.failure",
      ruleKey: "retry-after-failure",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "通知失败",
      lines: ["- test"],
    });
    await vi.waitFor(() => expect(deliverMock).toHaveBeenCalledTimes(2));
  });

  it("事件路由静音时记录 suppressed，不视为失败", async () => {
    deliverMock.mockResolvedValue(
      delivery({
        status: "suppressed",
        sent: [],
        failed: [],
        suppressed: ["main", "ops"],
      })
    );

    notifyWithCooldown({
      eventKey: "contact.message",
      ruleKey: "routed-muted",
      count: 1,
      cooldownMs: 60_000,
      type: "contact",
      title: "被静音的通知",
      lines: ["- test"],
    });

    await vi.waitFor(() =>
      expect(recordSentMock).toHaveBeenCalledWith(
        expect.objectContaining({
          delivery: "suppressed",
          suppressedTargets: ["main", "ops"],
          eventKey: "contact.message",
        })
      )
    );
    expect(recordFailureMock).not.toHaveBeenCalled();
    expect(prismaMock.auditAlertState.deleteMany).not.toHaveBeenCalled();
  });

  it("sendAlert 无冷却，按指定幂等键发送", async () => {
    sendAlert(
      "audit.daily_digest",
      "admin",
      "审计日报",
      ["- 总操作：1"],
      "audit-digest:2026-12-08"
    );

    await vi.waitFor(() => expect(deliverMock).toHaveBeenCalledTimes(1));
    expect(deliverMock.mock.calls[0][0]).toMatchObject({
      type: "admin",
      idempotencyKey: "audit-digest:2026-12-08",
      eventType: "alert_notification",
    });
    expect(recordSentMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "审计日报", ruleKey: null, delivery: "sent" })
    );
  });

  it("notifyOperationalEvent 无冷却，审批通知写历史并按幂等键入队", async () => {
    notifyOperationalEvent({
      eventKey: "approval.requested",
      idempotencyKey: "approval:approval-1:created",
      type: "admin",
      title: "新的 Owner 审批申请",
      lines: ["- 操作：调整积分"],
    });

    await vi.waitFor(() => expect(deliverMock).toHaveBeenCalledTimes(1));
    expect(deliverMock.mock.calls[0][0]).toMatchObject({
      idempotencyKey: "approval:approval-1:created",
      type: "admin",
      eventType: "alert_notification",
      aggregateId: "approval:approval-1:created",
    });
    expect(recordSentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "新的 Owner 审批申请",
        delivery: "sent",
        ruleKey: "approval:approval-1:created",
      })
    );
  });
});
