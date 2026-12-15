import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  findMany: vi.fn(),
  groupBy: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: { aggregate: mocks.aggregate, findMany: mocks.findMany },
    supportMessage: { groupBy: mocks.groupBy },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  SUPPORT_SENDER: { USER: "USER", SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
  markConversationReadForAdminTx: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: (...args: unknown[]) => mocks.notify(...args),
}));
vi.mock("@/lib/support-conversation-state", () => ({
  transitionSupportConversation: vi.fn(),
  isSupportStateConflict: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { scanSupportSlaAlerts } from "@/lib/support-alert";

describe("support SLA alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("sends one cooldown alert with handoff/active-unread counts and oldest ages", async () => {
    const now = new Date("2026-12-14T10:00:00+08:00");
    const oldestHandoff = new Date(now.getTime() - 90 * 60 * 1000);
    const oldestUnread = new Date(now.getTime() - 40 * 60 * 1000);
    mocks.aggregate.mockResolvedValueOnce({
      _count: 2,
      _min: { handoffRequestedAt: oldestHandoff },
    });
    mocks.groupBy.mockResolvedValueOnce([
      { conversationId: "c-active", _min: { createdAt: oldestUnread } },
    ]);

    const result = await scanSupportSlaAlerts(now);

    expect(result.alerted).toBe(true);
    expect(result.handoffCount).toBe(2);
    expect(result.activeUnreadCount).toBe(1);
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "support.sla",
        ruleKey: "support-sla",
        count: 3,
        lines: expect.arrayContaining([
          expect.stringContaining("待人工超时（>30 分钟）：2 个"),
          expect.stringContaining("已接待未读（>15 分钟）：1 个"),
        ]),
      })
    );
  });

  it("does nothing when both queues are within threshold", async () => {
    mocks.aggregate.mockResolvedValueOnce({ _count: 0, _min: { handoffRequestedAt: null } });
    mocks.groupBy.mockResolvedValueOnce([]);

    const result = await scanSupportSlaAlerts(new Date());

    expect(result.alerted).toBe(false);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("can be disabled by env", async () => {
    vi.stubEnv("ADVISOR_SLA_ALERTS_ENABLED", "false");
    const result = await scanSupportSlaAlerts(new Date());
    expect(result.enabled).toBe(false);
    expect(mocks.aggregate).not.toHaveBeenCalled();
    expect(mocks.groupBy).not.toHaveBeenCalled();
  });
});
