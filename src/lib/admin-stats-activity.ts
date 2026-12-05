import prisma from "./prisma";
import type { AdminActivityDay, AdminActivitySnapshot } from "./admin-stats-data";
import { getUtc8DateKey, getUtc8DayStart } from "./timezone";
import { apiConsole } from "./logger";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 365 天活动日历快照；失败时降级为空日历，避免拖垮整个仪表盘 */
export async function collectAdminActivitySnapshot(): Promise<AdminActivitySnapshot> {
  const now = new Date();
  const dayStart = getUtc8DayStart(now);
  const activityStartDay = new Date(dayStart.getTime() - 364 * DAY_MS);
  const activityStart = getUtc8DateKey(activityStartDay);
  const activityEnd = getUtc8DateKey(dayStart);
  const activityDays: AdminActivityDay[] = Array.from({ length: 365 }, (_, index) => ({
    date: getUtc8DateKey(new Date(activityStartDay.getTime() + index * DAY_MS)),
    users: 0,
    actions: 0,
    messages: 0,
  }));
  const activityByDate = new Map(activityDays.map((day) => [day.date, day]));

  let userRows: { day: string; count: bigint }[] = [];
  let messageRows: { day: string; count: bigint }[] = [];
  let actionRows: { day: string; count: bigint }[] = [];
  try {
    [userRows, messageRows, actionRows] = await Promise.all([
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
        SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
               count(*)::bigint AS count
        FROM "User"
        WHERE "createdAt" >= ${activityStartDay} AND "status" <> 'DELETED'
        GROUP BY 1
      `,
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
        SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
               count(*)::bigint AS count
        FROM "ContactMessage"
        WHERE "createdAt" >= ${activityStartDay}
        GROUP BY 1
      `,
      prisma.$queryRaw<{ day: string; count: bigint }[]>`
        SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
               count(*)::bigint AS count
        FROM "AuditLog"
        WHERE "createdAt" >= ${activityStartDay}
          AND "actorType" IN ('ADMIN', 'SYSTEM', 'INTEGRATION')
        GROUP BY 1
      `,
    ]);
  } catch (error) {
    apiConsole.warn("[AdminStats] 365 天活动聚合失败，仪表盘将展示空日历", error);
  }

  for (const row of userRows) {
    const target = activityByDate.get(row.day);
    if (target) target.users = Number(row.count);
  }
  for (const row of messageRows) {
    const target = activityByDate.get(row.day);
    if (target) target.messages = Number(row.count);
  }
  for (const row of actionRows) {
    const target = activityByDate.get(row.day);
    if (target) target.actions = Number(row.count);
  }

  return { activityStart, activityEnd, activityDays };
}
