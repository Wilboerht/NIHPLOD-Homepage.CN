import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  supportConversation: { count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  advisorProfile: { count: vi.fn(), deleteMany: vi.fn() },
}));

const mediaMock = vi.hoisted(() => ({
  deleteSupportChatAttachmentsForConversations: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/advisor-support", () => ({ ADVISOR_CHANNEL: "ADVISOR" }));
vi.mock("@/lib/support-chat-media", () => mediaMock);

import { advisorRetentionCutoffs, cleanupExpiredAdvisorData } from "@/lib/advisor-retention";

describe("advisor retention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.supportConversation.count.mockResolvedValue(2);
    prismaMock.supportConversation.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    prismaMock.supportConversation.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.advisorProfile.count.mockResolvedValue(1);
    prismaMock.advisorProfile.deleteMany.mockResolvedValue({ count: 1 });
    mediaMock.deleteSupportChatAttachmentsForConversations.mockResolvedValue({
      scanned: 0,
      deleted: 0,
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

    expect(result).toMatchObject({ conversations: 2, profiles: 1, dryRun: true });
    expect(prismaMock.supportConversation.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.advisorProfile.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes expired conversations and profiles", async () => {
    const result = await cleanupExpiredAdvisorData({
      now: new Date("2026-12-09T00:00:00.000Z"),
    });

    expect(result).toMatchObject({ conversations: 2, profiles: 1, dryRun: false });
    expect(prismaMock.supportConversation.deleteMany).toHaveBeenCalledWith({
      where: { channel: "ADVISOR", lastMessageAt: { lt: expect.any(Date) } },
    });
    expect(prismaMock.advisorProfile.deleteMany).toHaveBeenCalledWith({
      where: { updatedAt: { lt: expect.any(Date) } },
    });
  });
});
