/**
 * SSO 概览统计（单一数据来源）
 *
 * 仪表盘与 /api/admin/oauth/stats 共用，确保同名字段口径一致：
 * - 日/周/月边界统一按 UTC+8（站点主时区），周首为周一
 * - 活跃会话 = 未撤销且未过期
 * - 授权成功率 = 本月 authorize 事件的成功占比（无数据返回 null）
 * - 月度聚合一次 groupBy（clientId × event × success）同时得到事件分布、
 *   authorize 成功率与 Client 维度数据，避免多次 count 之间口径漂移
 */
import { prisma } from "./prisma";
import {
  getUtc8DateKey,
  getUtc8DayStart,
  getUtc8MonthStart,
  getUtc8WeekStartMonday,
} from "./timezone";

const DAY_MS = 24 * 60 * 60 * 1000;
const TREND_DAYS = 7;
const FAILURE_GROUP_LIMIT = 5;

export interface SsoOverview {
  activeClients: number;
  activeSessions: number;
  activeRefreshTokens: number;
  events: {
    today: number;
    thisWeek: number;
    thisMonth: number;
  };
  successRate: number | null;
  /** 本月 authorize 事件总数与失败数（成功率样本量） */
  authorize: {
    total: number;
    failed: number;
  };
  /** 本月全部失败事件数 */
  failedEventsThisMonth: number;
  eventsByType: Record<string, number>;
}

export interface SsoTrendPoint {
  /** UTC+8 日期键：YYYY-MM-DD */
  day: string;
  success: number;
  failed: number;
}

export interface SsoClientActivity {
  clientId: string;
  clientName: string | null;
  eventsThisMonth: number;
  failedEvents: number;
  authorizeTotal: number;
  authorizeFailed: number;
  successRate: number | null;
  activeSessions: number;
  lastEventAt: string | null;
}

/** 本月失败聚合：Client × 事件，按失败次数排序 */
export interface SsoFailureGroup {
  key: string;
  clientId: string | null;
  clientName: string | null;
  event: string;
  count: number;
  lastAt: string | null;
}

export interface SsoStatsDetail extends SsoOverview {
  /** 统计快照生成时间（缓存命中时为首次生成时间） */
  generatedAt: string;
  /** 本月 1 日（UTC+8），供前端拼接审计筛选链接 */
  monthStart: string;
  daily: SsoTrendPoint[];
  clients: SsoClientActivity[];
  failureGroups: SsoFailureGroup[];
}

interface SsoClientRow {
  clientId: string;
  name: string;
  isActive: boolean;
}

interface MonthlyGroupRow {
  clientId: string | null;
  event: string;
  success: boolean;
  _count: { _all: number };
  _max: { createdAt: Date | null };
}

interface SsoCoreSnapshot {
  clients: SsoClientRow[];
  activeSessions: number;
  activeSessionsByClient: Map<string, number>;
  activeRefreshTokens: number;
  todayEvents: number;
  weekEvents: number;
  monthStart: Date;
  monthlyGroups: MonthlyGroupRow[];
}

async function collectCore(now: Date): Promise<SsoCoreSnapshot> {
  const todayStart = getUtc8DayStart(now);
  const weekStart = getUtc8WeekStartMonday(now);
  const monthStart = getUtc8MonthStart(now);

  const [clients, sessionGroups, activeRefreshTokens, todayEvents, weekEvents, monthlyGroups] =
    await Promise.all([
      prisma.oAuthClient.findMany({
        select: { clientId: true, name: true, isActive: true },
      }),
      prisma.oAuthSession.groupBy({
        by: ["clientId"],
        where: { revokedAt: null, expiresAt: { gt: now } },
        _count: { _all: true },
      }),
      // 仅统计 OAuth 客户端 token；clientId 为空的是主站内部 refresh token，不能计入 SSO
      prisma.refreshToken.count({
        where: { revokedAt: null, expiresAt: { gt: now }, clientId: { not: null } },
      }),
      prisma.ssoAuditEvent.count({ where: { createdAt: { gte: todayStart } } }),
      prisma.ssoAuditEvent.count({ where: { createdAt: { gte: weekStart } } }),
      prisma.ssoAuditEvent.groupBy({
        by: ["clientId", "event", "success"],
        where: { createdAt: { gte: monthStart } },
        _count: { _all: true },
        _max: { createdAt: true },
      }),
    ]);

  const activeSessionsByClient = new Map<string, number>();
  let activeSessions = 0;
  for (const group of sessionGroups) {
    activeSessionsByClient.set(group.clientId, group._count._all);
    activeSessions += group._count._all;
  }

  return {
    clients,
    activeSessions,
    activeSessionsByClient,
    activeRefreshTokens,
    todayEvents,
    weekEvents,
    monthStart,
    monthlyGroups,
  };
}

function buildOverview(core: SsoCoreSnapshot): SsoOverview {
  const eventsByType: Record<string, number> = {};
  let thisMonth = 0;
  let failedEventsThisMonth = 0;
  let authorizeTotal = 0;
  let authorizeFailed = 0;

  for (const row of core.monthlyGroups) {
    const count = row._count._all;
    thisMonth += count;
    eventsByType[row.event] = (eventsByType[row.event] ?? 0) + count;
    if (!row.success) failedEventsThisMonth += count;
    if (row.event === "authorize") {
      authorizeTotal += count;
      if (!row.success) authorizeFailed += count;
    }
  }

  return {
    activeClients: core.clients.filter((client) => client.isActive).length,
    activeSessions: core.activeSessions,
    activeRefreshTokens: core.activeRefreshTokens,
    events: {
      today: core.todayEvents,
      thisWeek: core.weekEvents,
      thisMonth,
    },
    // 无数据时返回 null，由前端展示"暂无数据"，避免误导性的 100%
    successRate:
      authorizeTotal > 0
        ? Math.round(((authorizeTotal - authorizeFailed) / authorizeTotal) * 100)
        : null,
    authorize: { total: authorizeTotal, failed: authorizeFailed },
    failedEventsThisMonth,
    eventsByType,
  };
}

export async function getSsoOverview(): Promise<SsoOverview> {
  return buildOverview(await collectCore(new Date()));
}

/** 统计页专用：在概览基础上补近 7 日趋势、Client 维度与失败聚合 */
export async function getSsoStatsDetail(): Promise<SsoStatsDetail> {
  const now = new Date();
  const generatedAt = now.toISOString();
  const core = await collectCore(now);
  const dayStart = getUtc8DayStart(now);
  const trendStart = new Date(dayStart.getTime() - (TREND_DAYS - 1) * DAY_MS);

  const trendRows = await prisma.$queryRaw<{ day: string; success: bigint; failed: bigint }[]>`
    SELECT to_char(("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
           count(*) FILTER (WHERE "success")::bigint AS success,
           count(*) FILTER (WHERE NOT "success")::bigint AS failed
    FROM "SsoAuditEvent"
    WHERE "createdAt" >= ${trendStart}
    GROUP BY 1
    ORDER BY 1
  `;

  const trendByDay = new Map(trendRows.map((row) => [row.day, row]));
  const daily: SsoTrendPoint[] = Array.from({ length: TREND_DAYS }, (_, index) => {
    const day = getUtc8DateKey(new Date(trendStart.getTime() + index * DAY_MS));
    const row = trendByDay.get(day);
    return {
      day,
      success: Number(row?.success ?? 0),
      failed: Number(row?.failed ?? 0),
    };
  });

  const clientNameById = new Map(core.clients.map((client) => [client.clientId, client.name]));
  const perClient = new Map<
    string,
    {
      events: number;
      failedEvents: number;
      authorizeTotal: number;
      authorizeFailed: number;
      lastEventAt: Date | null;
    }
  >();
  for (const row of core.monthlyGroups) {
    if (!row.clientId) continue;
    const current = perClient.get(row.clientId) ?? {
      events: 0,
      failedEvents: 0,
      authorizeTotal: 0,
      authorizeFailed: 0,
      lastEventAt: null,
    };
    const count = row._count._all;
    current.events += count;
    if (!row.success) current.failedEvents += count;
    if (row.event === "authorize") {
      current.authorizeTotal += count;
      if (!row.success) current.authorizeFailed += count;
    }
    const last = row._max.createdAt;
    if (last && (!current.lastEventAt || last > current.lastEventAt)) {
      current.lastEventAt = last;
    }
    perClient.set(row.clientId, current);
  }
  // 本月无事件但仍有活跃会话的长会话 Client 也纳入运行状况
  for (const clientId of core.activeSessionsByClient.keys()) {
    if (!perClient.has(clientId)) {
      perClient.set(clientId, {
        events: 0,
        failedEvents: 0,
        authorizeTotal: 0,
        authorizeFailed: 0,
        lastEventAt: null,
      });
    }
  }

  const clients: SsoClientActivity[] = [...perClient.entries()]
    .map(([clientId, agg]) => ({
      clientId,
      clientName: clientNameById.get(clientId) ?? null,
      eventsThisMonth: agg.events,
      failedEvents: agg.failedEvents,
      authorizeTotal: agg.authorizeTotal,
      authorizeFailed: agg.authorizeFailed,
      successRate:
        agg.authorizeTotal > 0
          ? Math.round(((agg.authorizeTotal - agg.authorizeFailed) / agg.authorizeTotal) * 100)
          : null,
      activeSessions: core.activeSessionsByClient.get(clientId) ?? 0,
      lastEventAt: agg.lastEventAt?.toISOString() ?? null,
    }))
    .sort(
      (a, b) =>
        b.eventsThisMonth - a.eventsThisMonth ||
        b.activeSessions - a.activeSessions ||
        a.clientId.localeCompare(b.clientId)
    );

  const failureGroups = new Map<
    string,
    { clientId: string | null; event: string; count: number; lastAt: Date | null }
  >();
  for (const row of core.monthlyGroups) {
    if (row.success) continue;
    const key = `${row.clientId ?? "unknown"}:${row.event}`;
    const current = failureGroups.get(key) ?? {
      clientId: row.clientId,
      event: row.event,
      count: 0,
      lastAt: null,
    };
    current.count += row._count._all;
    const last = row._max.createdAt;
    if (last && (!current.lastAt || last > current.lastAt)) {
      current.lastAt = last;
    }
    failureGroups.set(key, current);
  }

  const topFailureGroups: SsoFailureGroup[] = [...failureGroups.entries()]
    .sort(
      ([, a], [, b]) => b.count - a.count || (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0)
    )
    .slice(0, FAILURE_GROUP_LIMIT)
    .map(([key, group]) => ({
      key,
      clientId: group.clientId,
      clientName: group.clientId ? (clientNameById.get(group.clientId) ?? null) : null,
      event: group.event,
      count: group.count,
      lastAt: group.lastAt?.toISOString() ?? null,
    }));

  return {
    ...buildOverview(core),
    generatedAt,
    monthStart: getUtc8DateKey(core.monthStart),
    daily,
    clients,
    failureGroups: topFailureGroups,
  };
}
