import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  prismaMock,
  verifyAuthMock,
  hasPermissionMock,
  createAuditLogMock,
  activeStatesMock,
  dismissalsMock,
} = vi.hoisted(() => ({
    prismaMock: {
      systemAlertEvent: {
        findMany: vi.fn(),
        count: vi.fn(),
      },
      auditLog: {
        findFirst: vi.fn(),
      },
    },
    verifyAuthMock: vi.fn(),
    hasPermissionMock: vi.fn(),
    createAuditLogMock: vi.fn(),
    activeStatesMock: vi.fn(),
    dismissalsMock: vi.fn(),
  }));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuthMock(...args),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: (...args: unknown[]) => hasPermissionMock(...args),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: (...args: unknown[]) => createAuditLogMock(...args),
}));
vi.mock("@/lib/system-alert-state", () => ({
  getActiveSystemAlertStates: (...args: unknown[]) => activeStatesMock(...args),
  listSystemAlertDismissals: (...args: unknown[]) => dismissalsMock(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET } from "../route";

const ADMIN = {
  id: "admin-1",
  email: "owner@test.com",
  name: "Owner",
  role: "owner",
  jti: "jti-1",
};

function request(query = "") {
  return new NextRequest(`http://localhost/api/admin/alerts/events${query}`);
}

describe("GET /api/admin/alerts/events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthMock.mockResolvedValue(ADMIN);
    hasPermissionMock.mockReturnValue(true);
    createAuditLogMock.mockResolvedValue(true);
    prismaMock.auditLog.findFirst.mockResolvedValue(null);
    prismaMock.systemAlertEvent.count.mockResolvedValue(1);
    prismaMock.systemAlertEvent.findMany.mockResolvedValue([
      {
        id: "event-1",
        alertKey: "cron",
        transition: "ACTIVATED",
        count: 3,
        previousCount: 0,
        occurredAt: new Date("2026-12-10T08:00:00.000Z"),
      },
    ]);
    activeStatesMock.mockResolvedValue([
      {
        key: "cron",
        label: "定时任务失败次数",
        href: "/admin/cron-tasks",
        severity: "warning",
        count: 3,
        firstSeenAt: new Date("2026-12-10T08:00:00.000Z"),
        lastSeenAt: new Date("2026-12-10T08:10:00.000Z"),
      },
    ]);
    dismissalsMock.mockResolvedValue([
      {
        alertKey: "cron",
        count: 3,
        dismissedAt: new Date("2026-12-10T08:05:00.000Z"),
        scope: "admin",
      },
    ]);
  });

  it("未登录返回 401", async () => {
    verifyAuthMock.mockResolvedValue(null);
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  it("缺少 audit:read 返回 403", async () => {
    hasPermissionMock.mockReturnValue(false);
    const res = await GET(request());
    expect(res.status).toBe(403);
    expect(prismaMock.systemAlertEvent.findMany).not.toHaveBeenCalled();
  });

  it("返回事件、活跃告警与分页，并映射告警定义", async () => {
    const res = await GET(request("?page=2&pageSize=10&alertKey=cron&transition=ACTIVATED"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(prismaMock.systemAlertEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { alertKey: "cron", transition: "ACTIVATED" },
        skip: 10,
        take: 10,
      })
    );
    expect(body.data.items).toEqual([
      {
        id: "event-1",
        alertKey: "cron",
        label: "定时任务失败次数",
        href: "/admin/cron-tasks",
        severity: "warning",
        transition: "ACTIVATED",
        count: 3,
        previousCount: 0,
        occurredAt: "2026-12-10T08:00:00.000Z",
      },
    ]);
    expect(body.data.pagination).toEqual({ page: 2, pageSize: 10, total: 1, totalPages: 1 });
    expect(body.data.activeStates).toEqual([
      {
        key: "cron",
        label: "定时任务失败次数",
        href: "/admin/cron-tasks",
        severity: "warning",
        count: 3,
        canManage: true,
        firstSeenAt: "2026-12-10T08:00:00.000Z",
        lastSeenAt: "2026-12-10T08:10:00.000Z",
      },
    ]);
    expect(body.data.dismissals).toEqual([
      {
        alertKey: "cron",
        count: 3,
        dismissedAt: "2026-12-10T08:05:00.000Z",
        scope: "admin",
      },
    ]);
    expect(body.data.canManageGlobal).toBe(true);
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "audit_log_view",
        detail: expect.objectContaining({ surface: "admin_alert_events" }),
      })
    );
  });

  it("按 UTC+8 日期范围过滤", async () => {
    const res = await GET(request("?startDate=2026-12-01&endDate=2026-12-07"));
    expect(res.status).toBe(200);

    const where = prismaMock.systemAlertEvent.findMany.mock.calls[0][0].where;
    expect(where.occurredAt.gte).toEqual(new Date("2026-11-30T16:00:00.000Z"));
    expect(where.occurredAt.lte).toEqual(new Date("2026-12-07T15:59:59.999Z"));
  });

  it("未知 alertKey 使用兜底展示", async () => {
    prismaMock.systemAlertEvent.findMany.mockResolvedValue([
      {
        id: "event-old",
        alertKey: "removed-alert",
        transition: "RESOLVED",
        count: 0,
        previousCount: 4,
        occurredAt: new Date("2026-12-10T08:00:00.000Z"),
      },
    ]);

    const res = await GET(request());
    const body = await res.json();

    expect(body.data.items[0]).toMatchObject({
      alertKey: "removed-alert",
      label: "removed-alert",
      href: null,
      severity: "warning",
      transition: "RESOLVED",
      previousCount: 4,
    });
  });

  it("非法日期返回 400", async () => {
    const res = await GET(request("?startDate=not-a-date"));
    expect(res.status).toBe(400);
    expect(prismaMock.systemAlertEvent.findMany).not.toHaveBeenCalled();
  });
});
