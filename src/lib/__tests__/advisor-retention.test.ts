import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  supportConversation: { count: vi.fn() },
  advisorProfile: { count: vi.fn(), deleteMany: vi.fn() },
  advisorAiConsent: { count: vi.fn(), deleteMany: vi.fn() },
}));

const cleanupMock = vi.hoisted(() => ({
  purgeExpiredAdvisorConversations: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/advisor-support", () => ({ ADVISOR_CHANNEL: "ADVISOR" }));
vi.mock("@/lib/support-chat-cleanup", () => cleanupMock);

import { advisorRetentionCutoffs, cleanupExpiredAdvisorData } from "@/lib/advisor-retention";

describe("advisor retention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.supportConversation.count.mockResolvedValue(2);
    prismaMock.advisorProfile.count.mockResolvedValue(1);
    prismaMock.advisorAiConsent.count.mockResolvedValue(1);
    prismaMock.advisorProfile.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.advisorAiConsent.deleteMany.mockResolvedValue({ count: 1 });
    cleanupMock.purgeExpiredAdvisorConversations.mockResolvedValue({
      conversations: 2,
      scanned: 3,
      queued: 3,
      failed: 0,
    });
  });

  it("uses the configured retention windows", () => {
    const now = new Date("2026-12-09T00:00:00.000Z");
    const cutoffs = advisorRetentionCutoffs(now);
    expect(cutoffs.chatDays).toBe(90);
    expect(cutoffs.profileDays).toBe(365);
    expect(cutoffs.chatCutoff.toISOString()).toBe("2026-09-10T00:00:00.000Z");
    expect(cutoffs.profileCutoff.toISOString()).toBe("2025-12-09T00:00:00.000Z");
  });

  it("supports a dry run without deleting", async () => {
    const result = await cleanupExpiredAdvisorData({
      now: new Date("2026-12-09T00:00:00.000Z"),
      dryRun: true,
    });

    expect(result).toMatchObject({
      conversations: 2,
      profiles: 1,
      aiConsents: 1,
      dryRun: true,
    });
    expect(cleanupMock.purgeExpiredAdvisorConversations).not.toHaveBeenCalled();
    expect(prismaMock.advisorProfile.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.advisorAiConsent.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes expired conversations, profiles and AI consents in batches", async () => {
    const result = await cleanupExpiredAdvisorData({
      now: new Date("2026-12-09T00:00:00.000Z"),
    });

    expect(result).toMatchObject({
      conversations: 2,
      profiles: 1,
      aiConsents: 1,
      dryRun: false,
    });
    expect(cleanupMock.purgeExpiredAdvisorConversations).toHaveBeenCalledWith({
      cutoff: expect.any(Date),
      limit: 200,
    });
    expect(prismaMock.advisorProfile.deleteMany).toHaveBeenCalledWith({
      where: { updatedAt: { lt: expect.any(Date) } },
    });
    expect(prismaMock.advisorAiConsent.deleteMany).toHaveBeenCalledWith({
      where: { updatedAt: { lt: expect.any(Date) } },
    });
  });
});
