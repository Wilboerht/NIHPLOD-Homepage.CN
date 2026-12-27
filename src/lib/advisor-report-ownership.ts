import { advisorRequest } from "@/lib/advisor-internal";

const OWNED_CACHE_TTL_MS = 5 * 60 * 1000;
const DENIED_CACHE_TTL_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 5000;
const ownershipCache = new Map<string, { owned: boolean; expiresAt: number }>();

function setCachedOwnership(key: string, owned: boolean): void {
  if (ownershipCache.size >= MAX_CACHE_ENTRIES) {
    // 防止长驻进程 Map 无界增长：先清理已过期项，仍满则淘汰最早插入项
    const now = Date.now();
    for (const [entryKey, entry] of ownershipCache) {
      if (entry.expiresAt <= now) ownershipCache.delete(entryKey);
    }
    while (ownershipCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = ownershipCache.keys().next().value;
      if (oldest === undefined) break;
      ownershipCache.delete(oldest);
    }
  }
  ownershipCache.set(key, {
    owned,
    expiresAt: Date.now() + (owned ? OWNED_CACHE_TTL_MS : DENIED_CACHE_TTL_MS),
  });
}

/**
 * 校验客户端传入的 reportSessionId 归属当前用户（测肤子站为报告数据源）。
 * 使用轻量 /api/internal/session-ownership（支持 userId 直接校验，避免 report-summary 的全报告读取与手机号/IP 限流），
 * 校验失败/上游不可用时忽略该报告上下文，避免跨账号报告引用被写入会话。
 */
export async function resolveOwnedReportSessionId(
  userId: string,
  candidate: string | null
): Promise<string | null> {
  if (!candidate) return null;
  const cacheKey = `${userId}:${candidate}`;
  const cached = ownershipCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.owned ? candidate : null;
  }

  try {
    const result = await advisorRequest<{ owned?: boolean; disabled?: boolean }>(
      "/api/internal/session-ownership",
      {
        query: { userId, sessionId: candidate },
        signQuery: true,
        timeoutMs: 1500,
      }
    );
    if (!result.ok) return null;
    const owned = result.data?.owned === true;
    setCachedOwnership(cacheKey, owned);
    return owned ? candidate : null;
  } catch {
    return null;
  }
}

export function clearReportOwnershipCache(): void {
  ownershipCache.clear();
}
