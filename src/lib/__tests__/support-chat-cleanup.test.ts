import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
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
  purgeExpiredAdvisorConversations,
  purgePendingSupportChatAttachments,
} from "@/lib/support-chat-cleanup";

function transactionTx(overrides: Record<string, unknown> = {}) {
  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    supportChatAttachment: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    supportConversation: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    supportMessage: {
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
    },
    mediaDeletionTask: {
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    ...overrides,
  };
}

describe("support chat cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deletes expired conversation DB rows before queueing media tasks", async () => {
    const tx = transactionTx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: "c1" }, { id: "c2" }]),
      supportChatAttachment: {
        findMany: vi.fn().mockResolvedValue([
          { objectKey: "private-local:chat-images/u/1.webp" },
          { objectKey: "private-oss:chat-images/u/2.webp" },
        ]),
        deleteMany: vi.fn(),
      },
      supportConversation: {
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      mediaDeletionTask: {
        createMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    });
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback(tx)
    );

    const result = await purgeExpiredAdvisorConversations({
      cutoff: new Date("2026-09-01T00:00:00Z"),
      limit: 200,
    });

    expect(tx.supportConversation.deleteMany).toHaveBeenCalled();
    expect(tx.mediaDeletionTask.createMany).toHaveBeenCalledWith({
      data: [
        { objectKey: "private-local:chat-images/u/1.webp", nextRetryAt: expect.any(Date) },
        { objectKey: "private-oss:chat-images/u/2.webp", nextRetryAt: expect.any(Date) },
      ],
      skipDuplicates: true,
    });
    expect(result).toMatchObject({ conversations: 2, scanned: 2, queued: 2, failed: 0 });
  });

  it("deletes PENDING rows first and queues files instead of unlinking in DB transaction", async () => {
    const tx = transactionTx({
      $queryRaw: vi.fn().mockResolvedValue([
        { id: "a1", objectKey: "private-local:chat-images/u/a.webp" },
      ]),
      supportChatAttachment: {
        findMany: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      mediaDeletionTask: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback(tx)
    );

    const result = await purgePendingSupportChatAttachments({
      now: new Date("2026-12-11T00:00:00Z"),
      limit: 500,
    });

    expect(tx.supportChatAttachment.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["a1"] } },
    });
    expect(tx.mediaDeletionTask.createMany).toHaveBeenCalledWith({
      data: [{ objectKey: "private-local:chat-images/u/a.webp", nextRetryAt: expect.any(Date) }],
      skipDuplicates: true,
    });
    expect(result).toMatchObject({ scanned: 1, deleted: 1, queued: 1, failed: 0 });
  });
});

