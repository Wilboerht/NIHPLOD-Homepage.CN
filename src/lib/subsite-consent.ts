import { advisorRequest } from "@/lib/advisor-internal";
import { apiConsole } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/** 主站法律文档 → 测肤子站 consent scope 映射（子站无 marketing scope） */
const DOCUMENT_TO_SUBSITE_SCOPE: Record<string, string> = {
  PRIVACY: "privacy",
  TERMS: "terms",
};
const SCOPE_TO_DOCUMENT: Record<string, "PRIVACY" | "TERMS"> = {
  privacy: "PRIVACY",
  terms: "TERMS",
};
const PENDING_PREFIX = "subsite_consent_sync_pending:";
const MAX_PENDING_ATTEMPTS = 20;
const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function subsiteConsentSyncPendingKey(userId: string): string {
  return `${PENDING_PREFIX}${userId}`;
}

interface SharedCacheLike {
  findMany?: (args: unknown) => Promise<Array<{ key: string; value: string }>>;
  upsert?: (args: unknown) => Promise<unknown>;
  deleteMany?: (args: unknown) => Promise<unknown>;
}

function sharedCacheStore(): SharedCacheLike | null {
  const store = (prisma as unknown as { sharedCacheEntry?: SharedCacheLike }).sharedCacheEntry;
  return store && typeof store.upsert === "function" && typeof store.deleteMany === "function"
    ? store
    : null;
}

async function attemptSubsiteConsentSync(
  userId: string,
  scopes: string[],
  action: "grant" | "revoke"
): Promise<{ ok: boolean; skipped?: boolean }> {
  if (scopes.length === 0) return { ok: true };
  let lastError: { status: number; code: string; message: string } | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await advisorRequest("/api/internal/user-data/consent", {
      method: "POST",
      query: { userId },
      body: { scopes, action },
      timeoutMs: 4000,
      signQuery: true,
    });
    if (result.ok) return { ok: true };
    lastError = { status: result.status, code: result.code, message: result.message };
    // 子站未配置内部密钥（本地/测试环境）：授予视为无需同步（撤回仍按失败处理以保证合规）
    if (action === "grant" && result.code === "NOT_CONFIGURED") return { ok: true, skipped: true };
    const retryable = result.status === 0 || result.status >= 500;
    if (!retryable) break;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  apiConsole.error(`[SubsiteConsent] ${action === "grant" ? "授予" : "撤回"}同步失败`, {
    userId,
    scopes,
    status: lastError?.status ?? 0,
    code: lastError?.code ?? "UPSTREAM_ERROR",
  });
  return { ok: false };
}

async function clearPendingSubsiteConsentSync(userId: string): Promise<void> {
  const store = sharedCacheStore();
  if (!store?.deleteMany) return;
  await store
    .deleteMany({ where: { key: subsiteConsentSyncPendingKey(userId) } })
    .catch(() => undefined);
}

/** 持久化待同步队列（复用 SharedCacheEntry，避免新增表/迁移） */
async function enqueuePendingSubsiteConsentSync(
  userId: string,
  scopes: string[],
  action: "grant" | "revoke"
): Promise<void> {
  const store = sharedCacheStore();
  if (!store?.upsert || scopes.length === 0) return;
  const key = subsiteConsentSyncPendingKey(userId);
  const value = JSON.stringify({ action, scopes, attempts: 0, updatedAt: new Date().toISOString() });
  try {
    // 原子覆盖为最新意图并重置 attempts
    await store.upsert({
      where: { key },
      create: { key, value, expiresAt: new Date(Date.now() + PENDING_TTL_MS) },
      update: { value, expiresAt: new Date(Date.now() + PENDING_TTL_MS) },
    });
  } catch (error) {
    apiConsole.error("[SubsiteConsent] 写入待同步队列失败", { userId, error: String(error) });
  }
}

async function syncSubsiteConsent(
  userId: string,
  documents: readonly string[],
  action: "grant" | "revoke"
): Promise<boolean> {
  const scopes = [
    ...new Set(documents.map((document) => DOCUMENT_TO_SUBSITE_SCOPE[document]).filter(Boolean)),
  ];
  if (scopes.length === 0) return true;

  const result = await attemptSubsiteConsentSync(userId, scopes, action);
  if (result.ok) {
    if (result.skipped) {
      // NOT_CONFIGURED 不代表真实同步成功：保留既有队列并入队当前意图，配置恢复后由 cron 重放
      await enqueuePendingSubsiteConsentSync(userId, scopes, action);
    } else {
      await clearPendingSubsiteConsentSync(userId);
    }
    return true;
  }
  await enqueuePendingSubsiteConsentSync(userId, scopes, action);
  return false;
}

export async function revokeSubsiteConsent(
  userId: string,
  documents: readonly string[]
): Promise<boolean> {
  return syncSubsiteConsent(userId, documents, "revoke");
}

export async function grantSubsiteConsent(
  userId: string,
  documents: readonly string[]
): Promise<boolean> {
  return syncSubsiteConsent(userId, documents, "grant");
}

/** cron：重放失败的主站→子站法律同意同步队列 */
export async function processPendingSubsiteConsentSync(
  options: { limit?: number } = {}
): Promise<{ processed: number; synced: number; failed: number; dropped: number }> {
  const stats = { processed: 0, synced: 0, failed: 0, dropped: 0 };
  const store = sharedCacheStore();
  if (!store?.findMany) return stats;
  let rows: Array<{ key: string; value: string }> = [];
  try {
    rows = await store.findMany({
      where: { key: { startsWith: PENDING_PREFIX } },
      orderBy: { updatedAt: "asc" },
      take: Math.max(1, Math.min(50, options.limit ?? 20)),
    });
  } catch (error) {
    apiConsole.warn("[SubsiteConsent] 读取待同步队列失败", { error: String(error) });
    return stats;
  }
  for (const row of rows) {
    stats.processed += 1;
    const userId = row.key.slice(PENDING_PREFIX.length);
    let parsed: { action?: unknown; scopes?: unknown; attempts?: unknown } = {};
    try {
      parsed = JSON.parse(row.value) as typeof parsed;
    } catch {
      parsed = {};
    }
    const action = parsed.action === "grant" || parsed.action === "revoke" ? parsed.action : null;
    const scopes = Array.isArray(parsed.scopes)
      ? [...new Set(parsed.scopes.filter((s): s is string => typeof s === "string" && Boolean(SCOPE_TO_DOCUMENT[s])))]
      : [];
    const attempts =
      typeof parsed.attempts === "number" && Number.isFinite(parsed.attempts)
        ? parsed.attempts
        : 0;
    if (!userId || !action || scopes.length === 0) {
      await store.deleteMany?.({ where: { key: row.key } }).catch(() => undefined);
      stats.dropped += 1;
      continue;
    }
    const result = await attemptSubsiteConsentSync(userId, scopes, action);
    if (result.ok && result.skipped) {
      // 内部密钥未配置：保留队列行，等待环境恢复
      stats.failed += 1;
      break;
    }
    if (result.ok) {
      await store.deleteMany?.({ where: { key: row.key } }).catch(() => undefined);
      stats.synced += 1;
      continue;
    }
    if (attempts + 1 >= MAX_PENDING_ATTEMPTS) {
      await store.deleteMany?.({ where: { key: row.key } }).catch(() => undefined);
      apiConsole.error("[SubsiteConsent] 同意同步重试耗尽，已丢弃", {
        userId,
        action,
        attempts: attempts + 1,
      });
      stats.dropped += 1;
      continue;
    }
    await store
      .upsert?.({
        where: { key: row.key },
        create: {
          key: row.key,
          value: JSON.stringify({ action, scopes, attempts: attempts + 1, updatedAt: new Date().toISOString() }),
          expiresAt: new Date(Date.now() + PENDING_TTL_MS),
        },
        update: {
          value: JSON.stringify({ action, scopes, attempts: attempts + 1, updatedAt: new Date().toISOString() }),
          expiresAt: new Date(Date.now() + PENDING_TTL_MS),
        },
      })
      .catch(() => undefined);
    stats.failed += 1;
  }
  return stats;
}
