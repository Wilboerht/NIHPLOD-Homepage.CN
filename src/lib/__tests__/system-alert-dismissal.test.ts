import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface DismissalRow {
  adminId: string;
  alertKey: string;
  count: number;
  dismissedAt: Date;
  updatedAt: Date;
}

const db = vi.hoisted(() => {
  const dismissals: DismissalRow[] = [];
  const prisma = {
    $transaction: vi.fn(async (input: unknown) => {
      if (typeof input === "function") {
        return (input as (client: typeof prisma) => Promise<unknown>)(prisma);
      }
      return Promise.all(input as Promise<unknown>[]);
    }),
    systemAlertDismissal: {
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { adminId_alertKey: { adminId: string; alertKey: string } };
          create: Omit<DismissalRow, "updatedAt">;
          update: Partial<DismissalRow>;
        }) => {
          const existing = dismissals.find(
            (row) =>
              row.adminId === where.adminId_alertKey.adminId &&
              row.alertKey === where.adminId_alertKey.alertKey
          );
          if (existing) {
            Object.assign(existing, update, { updatedAt: new Date() });
            return existing;
          }
          const row = { ...create, updatedAt: new Date() };
          dismissals.push(row);
          return row;
        }
      ),
      findMany: vi.fn(async () => dismissals),
      deleteMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            adminId?: string | { in: string[] };
            alertKey?: string;
            dismissedAt?: { lt: Date };
          };
        }) => {
          const before = dismissals.length;
          for (let i = dismissals.length - 1; i >= 0; i -= 1) {
            const row = dismissals[i];
            if (typeof where.adminId === "string" && row.adminId !== where.adminId) continue;
            if (
              where.adminId &&
              typeof where.adminId === "object" &&
              !where.adminId.in.includes(row.adminId)
            ) {
              continue;
            }
            if (where.alertKey && row.alertKey !== where.alertKey) continue;
            if (where.dismissedAt?.lt && !(row.dismissedAt < where.dismissedAt.lt)) continue;
            dismissals.splice(i, 1);
          }
          return { count: before - dismissals.length };
        }
      ),
    },
    systemAlertEvent: {
      deleteMany: vi.fn(async () => ({ count: 7 })),
    },
  };
  return { dismissals, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: db.prisma, default: db.prisma }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import {
  cleanupSystemAlertDismissals,
  cleanupSystemAlertEvents,
  dismissSystemAlerts,
  listSystemAlertDismissals,
  restoreAllSystemAlerts,
  restoreSystemAlert,
  SYSTEM_ALERT_GLOBAL_ADMIN_ID,
} from "@/lib/system-alert-state";
import { buildSystemAlerts } from "@/lib/system-alerts";

const ALERTS = buildSystemAlerts({ cronFailures24h: 3, emailSyncFailures: 2 });

describe("system alert dismissals", () => {
  const originalRetention = process.env.ADMIN_SYSTEM_ALERT_EVENT_RETENTION_DAYS;

  beforeEach(() => {
    vi.clearAllMocks();
    db.dismissals.length = 0;
  });

  afterEach(() => {
    if (originalRetention === undefined) delete process.env.ADMIN_SYSTEM_ALERT_EVENT_RETENTION_DAYS;
    else process.env.ADMIN_SYSTEM_ALERT_EVENT_RETENTION_DAYS = originalRetention;
  });

  it("按当前计数快照记录忽略", async () => {
    const count = await dismissSystemAlerts("admin-1", ALERTS);

    expect(count).toBe(2);
    expect(db.dismissals).toEqual([
      expect.objectContaining({ adminId: "admin-1", alertKey: "cron", count: 3 }),
      expect.objectContaining({ adminId: "admin-1", alertKey: "email-sync", count: 2 }),
    ]);
  });

  it("同一告警再次忽略时更新计数快照", async () => {
    await dismissSystemAlerts("admin-1", [ALERTS[0]]);
    await dismissSystemAlerts("admin-1", [{ ...ALERTS[0], count: 5 }]);

    expect(db.dismissals).toHaveLength(1);
    expect(db.dismissals[0]).toMatchObject({ alertKey: "cron", count: 5 });
  });

  it("列出与恢复忽略记录", async () => {
    await dismissSystemAlerts("admin-1", ALERTS);

    const listed = await listSystemAlertDismissals("admin-1");
    expect(listed).toHaveLength(2);

    await expect(restoreSystemAlert("admin-1", "cron")).resolves.toBe(true);
    await expect(restoreSystemAlert("admin-1", "cron")).resolves.toBe(false);
    expect(db.dismissals.map((row) => row.alertKey)).toEqual(["email-sync"]);
  });

  it("恢复全部提醒返回删除数量", async () => {
    await dismissSystemAlerts("admin-1", ALERTS);

    await expect(restoreAllSystemAlerts("admin-1")).resolves.toBe(2);
    expect(db.dismissals).toHaveLength(0);
  });

  it("全局忽略写入 sentinel，读取时标记 scope 并可恢复", async () => {
    await dismissSystemAlerts("owner-1", ALERTS, "global");
    expect(db.dismissals.every((row) => row.adminId === SYSTEM_ALERT_GLOBAL_ADMIN_ID)).toBe(true);

    const listed = await listSystemAlertDismissals("owner-2");
    expect(listed).toHaveLength(2);
    expect(listed.every((item) => item.scope === "global")).toBe(true);

    await expect(restoreSystemAlert("owner-2", "cron", "global")).resolves.toBe(true);
    await expect(restoreAllSystemAlerts("owner-2", "global")).resolves.toBe(1);
    expect(db.dismissals).toHaveLength(0);
  });

  it("清理超过忽略有效期的记录", async () => {
    await dismissSystemAlerts("admin-1", ALERTS);
    db.dismissals[0].dismissedAt = new Date("2020-01-01T00:00:00.000Z");

    const count = await cleanupSystemAlertDismissals(new Date("2026-01-01T00:00:00.000Z"));

    expect(count).toBe(1);
    expect(db.dismissals).toHaveLength(1);
  });

  it("按保留期清理告警事件", async () => {
    process.env.ADMIN_SYSTEM_ALERT_EVENT_RETENTION_DAYS = "30";
    const now = new Date("2026-12-10T08:00:00.000Z");

    const count = await cleanupSystemAlertEvents(now);

    expect(count).toBe(7);
    expect(db.prisma.systemAlertEvent.deleteMany).toHaveBeenCalledWith({
      where: { occurredAt: { lt: new Date("2026-11-10T08:00:00.000Z") } },
    });
  });
});
