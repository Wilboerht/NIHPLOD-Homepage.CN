import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/advisor-support", () => ({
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
  transitionSupportConversation,
} from "@/lib/support-conversation-state";

const tx = {
  supportConversation: {
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
};

describe("support conversation state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      stateVersion: 2,
      assignedAdminId: null,
      assignedAdminAt: null,
    });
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
