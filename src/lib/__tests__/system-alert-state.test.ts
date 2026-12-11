import { beforeEach, describe, expect, it, vi } from "vitest";

interface StateRow {
  key: string;
  active: boolean;
  count: number;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  resolvedAt: Date | null;
}

interface EventRow {
  alertKey: string;
  transition: "ACTIVATED" | "RESOLVED";
  count: number;
  previousCount: number;
  occurredAt: Date;
}

const db = vi.hoisted(() => {
  const states = new Map<string, StateRow>();
  const events: EventRow[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => [{ locked: true }]),
    systemAlertState: {
      findMany: vi.fn(async () => Array.from(states.values())),
      create: vi.fn(async ({ data }: { data: StateRow }) => {
        states.set(data.key, { ...data });
        return data;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { key: string }; data: Partial<StateRow> }) => {
          const previous = states.get(where.key);
          if (!previous) throw new Error("state not found");
          const next = { ...previous, ...data };
          states.set(where.key, next);
          return next;
        }
      ),
    },
    systemAlertEvent: {
      create: vi.fn(async ({ data }: { data: EventRow }) => {
        events.push(data);
        return data;
      }),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    systemAlertDismissal: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  return { states, events, tx, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: db.prisma, default: db.prisma }));

import { syncSystemAlertStates } from "@/lib/system-alert-state";

const NOW = new Date("2026-12-10T08:00:00.000Z");

describe("syncSystemAlertStates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.states.clear();
    db.events.length = 0;
    db.tx.$queryRaw.mockResolvedValue([{ locked: true }]);
  });

  it("首次检测到活跃告警时创建状态与 ACTIVATED 事件", async () => {
    const transitions = await syncSystemAlertStates(NOW, { cronFailures24h: 2 });

    expect(transitions).toEqual([
      { key: "cron", transition: "ACTIVATED", count: 2, previousCount: 0 },
    ]);
    expect(db.states.size).toBe(5);
    expect(db.states.get("cron")).toMatchObject({
      active: true,
      count: 2,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      resolvedAt: null,
    });
    expect(db.events).toEqual([
      {
        alertKey: "cron",
        transition: "ACTIVATED",
        count: 2,
        previousCount: 0,
        occurredAt: NOW,
      },
    ]);
  });

  it("持续活跃只更新计数与 lastSeenAt，不重复写事件", async () => {
    await syncSystemAlertStates(NOW, { cronFailures24h: 2 });
    const later = new Date(NOW.getTime() + 2 * 60 * 1000);
    const transitions = await syncSystemAlertStates(later, { cronFailures24h: 3 });

    expect(transitions).toEqual([]);
    expect(db.events).toHaveLength(1);
    expect(db.states.get("cron")).toMatchObject({
      active: true,
      count: 3,
      lastSeenAt: later,
    });
  });

  it("恢复时写入 RESOLVED 事件并保留恢复前计数", async () => {
    await syncSystemAlertStates(NOW, { cronFailures24h: 2 });
    const later = new Date(NOW.getTime() + 2 * 60 * 1000);
    const transitions = await syncSystemAlertStates(later, {});

    expect(transitions).toEqual([
      { key: "cron", transition: "RESOLVED", count: 0, previousCount: 2 },
    ]);
    expect(db.states.get("cron")).toMatchObject({
      active: false,
      count: 0,
      resolvedAt: later,
    });
    expect(db.events[1]).toEqual({
      alertKey: "cron",
      transition: "RESOLVED",
      count: 0,
      previousCount: 2,
      occurredAt: later,
    });
    // 告警恢复后清空所有管理员的忽略记录，便于下次重新提醒
    expect(db.prisma.systemAlertDismissal.deleteMany).toHaveBeenCalledWith({
      where: { alertKey: { in: ["cron"] } },
    });
  });

  it("再次触发时重新记录 firstSeenAt 与 ACTIVATED", async () => {
    await syncSystemAlertStates(NOW, { cronFailures24h: 2 });
    const resolvedAt = new Date(NOW.getTime() + 60_000);
    await syncSystemAlertStates(resolvedAt, {});
    const reactivatedAt = new Date(NOW.getTime() + 120_000);
    const transitions = await syncSystemAlertStates(reactivatedAt, { cronFailures24h: 1 });

    expect(transitions).toEqual([
      { key: "cron", transition: "ACTIVATED", count: 1, previousCount: 0 },
    ]);
    expect(db.states.get("cron")).toMatchObject({
      active: true,
      firstSeenAt: reactivatedAt,
      resolvedAt: null,
    });
    expect(db.events).toHaveLength(3);
  });

  it("无告警时只创建 inactive 状态，不写事件", async () => {
    const transitions = await syncSystemAlertStates(NOW, {});

    expect(transitions).toEqual([]);
    expect(db.events).toHaveLength(0);
    expect(db.states.size).toBe(5);
    expect(db.states.get("webhooks")?.active).toBe(false);
  });

  it("拿不到 advisory lock 时直接跳过", async () => {
    db.tx.$queryRaw.mockResolvedValue([{ locked: false }]);

    const transitions = await syncSystemAlertStates(NOW, { cronFailures24h: 2 });

    expect(transitions).toEqual([]);
    expect(db.tx.systemAlertState.findMany).not.toHaveBeenCalled();
    expect(db.events).toHaveLength(0);
  });
});
