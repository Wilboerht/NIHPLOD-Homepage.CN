import type { Prisma } from "@/generated/prisma/client";

export const EMAIL_SYNC_ALERT_GRACE_MS = 15 * 60 * 1000;
export const EMAIL_SYNC_ALERT_FAILURE_THRESHOLD = 3;

export interface EmailSyncAlertAccount {
  isEnabled: boolean;
  lastSyncError: string | null;
  lastSyncErrorAt: Date | string | null;
  syncFailureCount: number;
}

export function isEmailSyncAlertRelevant(
  account: EmailSyncAlertAccount,
  now = new Date()
): boolean {
  if (!account.isEnabled || !account.lastSyncError) return false;
  if (account.syncFailureCount >= EMAIL_SYNC_ALERT_FAILURE_THRESHOLD) return true;
  if (!account.lastSyncErrorAt) return false;
  const failedAt = new Date(account.lastSyncErrorAt).getTime();
  return Number.isFinite(failedAt) && now.getTime() - failedAt >= EMAIL_SYNC_ALERT_GRACE_MS;
}

export function getEmailSyncAlertWhere(now = new Date()): Prisma.EmailAccountWhereInput {
  return {
    isEnabled: true,
    lastSyncError: { not: null },
    OR: [
      { syncFailureCount: { gte: EMAIL_SYNC_ALERT_FAILURE_THRESHOLD } },
      { lastSyncErrorAt: { lte: new Date(now.getTime() - EMAIL_SYNC_ALERT_GRACE_MS) } },
    ],
  };
}
