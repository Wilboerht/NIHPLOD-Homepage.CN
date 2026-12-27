/**
 * 复测提醒编排（官网 cron 每日调用）。
 * 默认回看 7 天，结合 NotificationOutbox 幂等键，停跑后可补发且不会重复通知。
 */
import { advisorJson } from "@/lib/advisor-internal";
import { notifySkinRetestReminder } from "@/lib/skin-notify";

interface RetestDueResponse {
  users?: Array<{ userId?: string; lastTestAt?: string | null }>;
  page?: { hasMore?: boolean; nextCursor?: string | null };
}

const SEND_CONCURRENCY = 10;
const PAGE_SIZE = 500;
const LOOKBACK_DAYS = 7;
const MAX_PAGES = 100;

type DueUser = { userId: string; lastTestAt?: string | null };

async function fetchDueUsers(): Promise<DueUser[]> {
  const users = new Map<string, DueUser>();
  let cursor: string | null = null;

  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
    const query: Record<string, string | number> = {
      limit: PAGE_SIZE,
      lookbackDays: LOOKBACK_DAYS,
    };
    if (cursor) query.cursor = cursor;
    // 查询参数必须通过 options.query 传入：子站验签按 pathname + canonical query 计算签名，
    // 若把 query 直接拼进 path 会导致签名串不一致（401）且失败被静默吞成空列表。
    const data = await advisorJson<RetestDueResponse>("/api/internal/retest-due", {
      query,
      signQuery: true,
      timeoutMs: 30000,
    });
    if (!data) {
      throw new Error("复测候选查询失败：子站内部接口不可用或鉴权失败");
    }
    for (const user of data.users ?? []) {
      if (!user || typeof user.userId !== "string" || !user.userId) continue;
      users.set(`${user.userId}:${user.lastTestAt ?? ""}`, {
        userId: user.userId,
        lastTestAt: user.lastTestAt,
      });
    }
    if (!data.page?.hasMore) return [...users.values()];
    if (!data.page.nextCursor) {
      throw new Error("复测候选分页缺少 nextCursor");
    }
    cursor = data.page.nextCursor;
  }
  throw new Error(`复测候选分页超过 ${MAX_PAGES} 页`);
}

export async function sendRetestReminders(): Promise<{ due: number; attempted: number }> {
  const users = await fetchDueUsers();
  if (users.length === 0) return { due: 0, attempted: 0 };

  let attempted = 0;
  for (let i = 0; i < users.length; i += SEND_CONCURRENCY) {
    const chunk = users.slice(i, i + SEND_CONCURRENCY);
    const results = await Promise.all(
      chunk.map((user) => notifySkinRetestReminder({
        userId: user.userId,
        lastTestAt: user.lastTestAt,
      }))
    );
    attempted += results.filter((accepted) => accepted !== false).length;
  }
  return { due: users.length, attempted };
}
