/**
 * 告警基础设施测试：冷却去重、异步发送、重复告警抑制。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const prismaMock = vi.hoisted(() => {
  const state = new Map<string, { lastSentAt: Date; lastCount: number }>();
  return {
    state,
    auditAlertState: {
      findUnique: vi.fn(async ({ where }: { where: { ruleKey: string } }) => {
        const row = state.get(where.ruleKey);
        return row ? { ruleKey: where.ruleKey, ...row } : null;
      }),
      upsert: vi.fn(
        async ({
          where,
          create,
        }: {
          where: { ruleKey: string };
          create: { lastSentAt: Date; lastCount: number };
        }) => {
          state.set(where.ruleKey, {
            lastSentAt: create.lastSentAt,
            lastCount: create.lastCount,
          });
          return { ruleKey: where.ruleKey, ...create };
        }
      ),
    },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const mockSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wecom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/wecom")>();
  return { ...actual, sendWecomNotification: mockSend };
});

const mockAudit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/audit", () => ({ createAuditLog: mockAudit }));

import { claimAlert, notifyWithCooldown } from "@/lib/alert-notify";

describe("alert-notify", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.state.clear();
    mockSend.mockResolvedValue({ success: true });
    mockAudit.mockResolvedValue(undefined);
  });

  it("冷却期内同一 ruleKey 只 claim 成功一次", async () => {
    const now = new Date("2026-10-28T00:00:00Z");
    expect(await claimAlert("test-key", 1, 60_000, now)).toBe(true);
    expect(await claimAlert("test-key", 1, 60_000, new Date(now.getTime() + 30_000))).toBe(false);
    expect(await claimAlert("test-key", 1, 60_000, new Date(now.getTime() + 61_000))).toBe(true);
  });

  it("notifyWithCooldown 首次发送，冷却期内不重复发送", async () => {
    notifyWithCooldown({
      ruleKey: "cron-failure:test",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(mockSend.mock.calls[0][1]).toBe("admin");
    expect(mockSend.mock.calls[0][0]).toContain("## 定时任务失败");

    notifyWithCooldown({
      ruleKey: "cron-failure:test",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("发送成功时写入站内告警历史，不写失败审计", async () => {
    notifyWithCooldown({
      ruleKey: "cron-failure:audit-ok",
      count: 1,
      cooldownMs: 60_000,
      type: "admin",
      title: "定时任务失败",
      lines: ["- 任务：test"],
    });

    await vi.waitFor(() => expect(mockAudit).toHaveBeenCalledTimes(1));
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "admin_alert_sent",
        targetType: "notification",
        targetId: "cron-failure:audit-ok",
        outcome: "SUCCESS",
        source: "SYSTEM",
      })
    );
    expect(mockAudit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "alert_delivery_failed" })
    );
  });

  it("告警投递失败时落审计，避免通知系统故障全链路静默", async () => {
    mockSend.mockResolvedValue({ success: false, error: "WECOM_BOT_WEBHOOK not configured" });

    notifyWithCooldown({
      ruleKey: "notification-outbox-dead",
      count: 2,
      cooldownMs: 60_000,
      type: "admin",
      title: "事务通知出现死信",
      lines: ["- 新增死信：2 条"],
    });

    await vi.waitFor(() => expect(mockAudit).toHaveBeenCalledTimes(2));
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "alert_delivery_failed",
        targetType: "notification",
        outcome: "FAILURE",
        source: "SYSTEM",
        detail: expect.objectContaining({
          title: "事务通知出现死信",
          type: "admin",
          error: "WECOM_BOT_WEBHOOK not configured",
        }),
      })
    );
  });
});
