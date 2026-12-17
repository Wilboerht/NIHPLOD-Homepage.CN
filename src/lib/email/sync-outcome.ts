import { prisma } from "@/lib/prisma";

export async function recordEmailSyncOutcome(
  accountId: string,
  error: string | null
): Promise<void> {
  const now = new Date();
  if (error) {
    await prisma.$transaction([
      prisma.emailAccount.updateMany({
        where: { id: accountId, lastSyncErrorAt: null },
        data: { lastSyncErrorAt: now },
      }),
      prisma.emailAccount.update({
        where: { id: accountId },
        data: {
          lastSyncAt: now,
          lastSyncError: error,
          syncFailureCount: { increment: 1 },
        },
      }),
    ]);
    return;
  }

  await prisma.emailAccount.update({
    where: { id: accountId },
    data: {
      lastSyncAt: now,
      lastSyncError: null,
      lastSyncErrorAt: null,
      syncFailureCount: 0,
    },
  });
}
