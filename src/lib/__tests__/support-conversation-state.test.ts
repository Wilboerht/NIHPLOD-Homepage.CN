import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
}));

import {
  claimSupportConversation,
  isSupportStateConflict,
  SupportAdminCapacityError,
  SupportQueueOrderError,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";

const tx = {
  $queryRaw: vi.fn(),
  supportConversation: {
    updateMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    count: vi.fn(),
  },
};

describe("support conversation state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([]);
    tx.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      stateVersion: 2,
      assignedAdminId: null,
      assignedAdminAt: null,
    });
    tx.supportConversation.findUnique.mockResolvedValue({
      status: "AI_ACTIVE",
      assignedAdminId: null,
      handoffRequestedAt: null,
    });
    tx.supportConversation.findFirst.mockResolvedValue(null);
    tx.supportConversation.count.mockResolvedValue(0);
  });

  it("transitions with status + stateVersion CAS and increments version", async () => {
    tx.supportConversation.updateMany.mockResolvedValue({ count: 1 });

    await transitionSupportConversation(tx as never, {
      conversationId: "c1",
      toStatus: "HUMAN_REQUESTED",
      fromStatuses: ["AI_ACTIVE"],
      expectedStateVersion: 1,
      data: { handoffRequestedAt: new Date("2026-12-11T00:00:00Z") },
    });

    expect(tx.supportConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "c1",
          status: { in: ["AI_ACTIVE"] },
          stateVersion: 1,
        },
        data: expect.objectContaining({
          status: "HUMAN_REQUESTED",
          stateVersion: { increment: 1 },
        }),
      })
    );
  });

  it("throws a typed conflict when CAS misses", async () => {
    tx.supportConversation.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      transitionSupportConversation(tx as never, {
        conversationId: "c1",
        toStatus: "HUMAN_REQUESTED",
        expectedStateVersion: 1,
      })
    ).rejects.toSatisfy((error: unknown) => {
      expect(isSupportStateConflict(error)).toBe(true);
      return true;
    });
  });

  it("claims an unassigned conversation and enters human active", async () => {
    tx.supportConversation.updateMany.mockResolvedValue({ count: 1 });

    await claimSupportConversation(tx as never, {
      conversationId: "c1",
      adminId: "admin-1",
      expectedStateVersion: 1,
    });

    expect(tx.supportConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "c1",
          stateVersion: 1,
          OR: expect.arrayContaining([{ assignedAdminId: null }]),
        }),
        data: expect.objectContaining({
          assignedAdminId: "admin-1",
          status: "HUMAN_ACTIVE",
          stateVersion: { increment: 1 },
        }),
      })
    );
  });

  it("rejects claim when admin active limit is reached", async () => {
    tx.supportConversation.count.mockResolvedValue(5);

    await expect(
      claimSupportConversation(tx as never, {
        conversationId: "c1",
        adminId: "admin-1",
      })
    ).rejects.toBeInstanceOf(SupportAdminCapacityError);
  });

  it("rejects claiming a newer waiting conversation when an older one exists", async () => {
    tx.supportConversation.findUnique.mockResolvedValue({
      status: "HUMAN_REQUESTED",
      assignedAdminId: null,
      handoffRequestedAt: new Date("2026-12-11T10:00:00Z"),
    });
    tx.supportConversation.findFirst.mockResolvedValue({ id: "older" });

    await expect(
      claimSupportConversation(tx as never, {
        conversationId: "c1",
        adminId: "admin-1",
      })
    ).rejects.toBeInstanceOf(SupportQueueOrderError);
  });

  it("does not claim a conversation held by another active admin", async () => {
    tx.supportConversation.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      claimSupportConversation(tx as never, {
        conversationId: "c1",
        adminId: "admin-1",
      })
    ).rejects.toSatisfy((error: unknown) => {
      expect(isSupportStateConflict(error)).toBe(true);
      return true;
    });
  });
});
