import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  identityCount: vi.fn(),
  userFind: vi.fn(),
  enqueue: vi.fn(),
  claim: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    externalIdentity: { count: mocks.identityCount },
    user: { findUnique: mocks.userFind },
  },
}));
vi.mock("@/lib/notification-outbox", () => ({
  enqueueNotification: (...args: unknown[]) => mocks.enqueue(...args),
}));
vi.mock("@/lib/alert-notify", () => ({
  claimAlertWithToken: (...args: unknown[]) => mocks.claim(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { notifyAdvisorHumanReply } from "@/lib/support-reply-notify";

describe("advisor human reply notification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mocks.claim.mockResolvedValue({ claimed: true, claimedAt: new Date() });
    mocks.identityCount.mockResolvedValue(1);
    mocks.userFind.mockResolvedValue({ phone: "13800138000" });
    mocks.enqueue.mockResolvedValue("outbox-1");
  });

  it("is a no-op when neither mini-program template nor SMS is enabled", async () => {
    const result = await notifyAdvisorHumanReply({
      conversationId: "c1",
      userId: "u1",
    });
    expect(result).toBe(false);
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("enqueues one mini-program notification within cooldown", async () => {
    vi.stubEnv("MP_ADVISOR_TEMPLATE_REPLY", "tpl-advisor");
    const result = await notifyAdvisorHumanReply({
      conversationId: "c1",
      userId: "u1",
      occurredAt: new Date("2026-12-14T10:00:00Z"),
    });
    expect(result).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "MINIPROGRAM",
        templateKey: "advisor_reply",
        userId: "u1",
        payload: expect.objectContaining({ conversationId: "c1" }),
      })
    );
  });

  it("skips when the cooldown claim is lost", async () => {
    vi.stubEnv("MP_ADVISOR_TEMPLATE_REPLY", "tpl-advisor");
    mocks.claim.mockResolvedValue({ claimed: false, claimedAt: null });
    const result = await notifyAdvisorHumanReply({ conversationId: "c1", userId: "u1" });
    expect(result).toBe(false);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("enqueues SMS only when explicitly enabled and phone is valid", async () => {
    vi.stubEnv("ADVISOR_REPLY_SMS_ENABLED", "true");
    const result = await notifyAdvisorHumanReply({ conversationId: "c1", userId: "u1" });
    expect(result).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "SMS", templateKey: "advisor_reply" })
    );
  });
});
