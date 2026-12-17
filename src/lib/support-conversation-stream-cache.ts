import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";

const GLOBAL_SNAPSHOT_TTL_MS = 5000;

interface GlobalSnapshot {
  handoff: number;
  activeUnread: number;
}

let globalSnapshotCache: { expiresAt: number; value: Promise<GlobalSnapshot> } | null = null;

export function getGlobalSupportSnapshot(): Promise<GlobalSnapshot> {
  const now = Date.now();
  if (!globalSnapshotCache || globalSnapshotCache.expiresAt <= now) {
    const value = Promise.all([
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, status: SUPPORT_STATUS.HUMAN_REQUESTED },
      }),
      prisma.supportConversation.count({
        where: {
          channel: ADVISOR_CHANNEL,
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
          adminUnreadCount: { gt: 0 },
        },
      }),
    ]).then(([handoff, activeUnread]) => ({ handoff, activeUnread }));
    globalSnapshotCache = { value, expiresAt: now + GLOBAL_SNAPSHOT_TTL_MS };
    void value.catch(() => {
      if (globalSnapshotCache?.value === value) globalSnapshotCache = null;
    });
  }
  return globalSnapshotCache.value;
}

export function _clearSupportStreamCacheForTests(): void {
  globalSnapshotCache = null;
}
