/**
 * 多实例共享的短期凭证缓存（微信 access_token / JSAPI ticket 等）。
 *
 * 以数据库为唯一事实源，解决进程内存缓存的多实例刷新竞争：
 * - 直读共享缓存，有效即返回；
 * - 需要刷新时用 PostgreSQL advisory lock 跨实例互斥，锁内 double-check 后再刷新写回；
 * - 拿不到锁说明其他实例正在刷新，短暂轮询等待其结果；
 * - 数据库不可用时回退为直接调用供应商接口（可用性优先，不写库）。
 */
import { createHash } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";

export interface SharedTokenEntry {
  value: string;
  /** 过期时间的 epoch 毫秒（写入方应已扣除安全缓冲） */
  expiresAt: number;
}

type Tx = Prisma.TransactionClient;

function lockKeyFor(cacheKey: string): bigint {
  // advisory lock 需要 64 位整数：取 key 的 SHA-256 前 8 字节
  return createHash("sha256").update(cacheKey).digest().readBigInt64BE(0);
}

async function readEntry(key: string, tx?: Tx): Promise<SharedTokenEntry | null> {
  const client = tx ?? prisma;
  if (!client.sharedCacheEntry) return null; // 测试 mock 无该模型时走回退路径
  const row = await client.sharedCacheEntry.findUnique({ where: { key } });
  return row ? { value: row.value, expiresAt: row.expiresAt.getTime() } : null;
}

async function writeEntry(key: string, entry: SharedTokenEntry, tx: Tx): Promise<void> {
  await tx.sharedCacheEntry.upsert({
    where: { key },
    create: { key, value: entry.value, expiresAt: new Date(entry.expiresAt) },
    update: { value: entry.value, expiresAt: new Date(entry.expiresAt) },
  });
}

/** 使共享缓存失效（多实例同时生效）；数据库失败仅记录，内存失效由调用方自行处理 */
export async function deleteSharedCacheEntry(key: string): Promise<void> {
  try {
    if (!prisma.sharedCacheEntry) return;
    await prisma.sharedCacheEntry.deleteMany({ where: { key } });
  } catch (error) {
    apiConsole.warn(`[SharedCache] 删除失败（${key}）:`, error);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getOrRefreshSharedToken(params: {
  key: string;
  /** 距离过期不足该毫秒数即视为需要刷新（调用方若已含缓冲可传 0） */
  refreshSkewMs?: number;
  /** 调用供应商接口刷新，返回新凭证与过期时间；只在锁内或回退路径执行 */
  refresh: () => Promise<SharedTokenEntry>;
}): Promise<SharedTokenEntry> {
  const { key, refresh, refreshSkewMs = 0 } = params;
  const isValid = (entry: SharedTokenEntry | null): entry is SharedTokenEntry =>
    Boolean(entry && entry.expiresAt - refreshSkewMs > Date.now());

  // 1. 直读共享缓存
  try {
    const entry = await readEntry(key);
    if (isValid(entry)) return entry;
  } catch (error) {
    apiConsole.warn(`[SharedCache] 读取失败（${key}），回退为直接刷新:`, error);
    return refresh();
  }

  // 2. 加锁刷新（锁内 double-check，其他实例可能刚刷新完）
  try {
    const lockedResult = await prisma.$transaction(
      async (tx): Promise<SharedTokenEntry | null> => {
        const rows = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${lockKeyFor(key)}) AS locked
        `;
        if (!rows[0]?.locked) return null; // 其他实例正在刷新，交由外层轮询
        const fresh = await readEntry(key, tx);
        if (isValid(fresh)) return fresh;
        const entry = await refresh();
        await writeEntry(key, entry, tx);
        return entry;
      },
      // 刷新含供应商网络请求，给足事务窗口但避免无限占用
      { timeout: 20_000, maxWait: 5_000 }
    );
    if (lockedResult) return lockedResult;
  } catch (error) {
    apiConsole.warn(`[SharedCache] 加锁刷新失败（${key}），回退为直接刷新:`, error);
    return refresh();
  }

  // 3. 未拿到锁：短暂轮询等待正在刷新的实例写回
  for (let i = 0; i < 10; i++) {
    await sleep(300);
    try {
      const entry = await readEntry(key);
      if (isValid(entry)) return entry;
    } catch {
      break; // DB 异常直接跳出轮询，走兜底刷新
    }
  }

  // 4. 兜底：自行刷新（不写库，避免与持锁实例竞争写）
  return refresh();
}
