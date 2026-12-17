import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  emailAccount: {
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: prismaMock,
  default: prismaMock,
}));

import { recordEmailSyncOutcome } from "@/lib/email/sync-outcome";

describe("邮件同步结果记录", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(async (operations: Promise<unknown>[]) =>
      Promise.all(operations)
    );
  });

  it("失败时保留首次失败时间并累计连续失败次数", async () => {
    await recordEmailSyncOutcome("account-1", "IMAP 连接超时");

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.emailAccount.updateMany).toHaveBeenCalledWith({
      where: { id: "account-1", lastSyncErrorAt: null },
      data: { lastSyncErrorAt: expect.any(Date) },
    });
    expect(prismaMock.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "account-1" },
      data: {
        lastSyncAt: expect.any(Date),
        lastSyncError: "IMAP 连接超时",
        syncFailureCount: { increment: 1 },
      },
    });
  });

  it("成功时清空错误、首次失败时间和连续失败次数", async () => {
    await recordEmailSyncOutcome("account-1", null);

    expect(prismaMock.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "account-1" },
      data: {
        lastSyncAt: expect.any(Date),
        lastSyncError: null,
        lastSyncErrorAt: null,
        syncFailureCount: 0,
      },
    });
  });
});
