import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, verifyAuthMock, hasPermissionMock, createAuditLogMock } = vi.hoisted(() => ({
  prismaMock: {
    auditLog: {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
    },
  },
  verifyAuthMock: vi.fn(),
  hasPermissionMock: vi.fn(),
  createAuditLogMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: prismaMock, prisma: prismaMock }));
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
  return new NextRequest(`http://localhost/api/admin/alerts${query}`);
}

describe("GET /api/admin/alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthMock.mockResolvedValue(ADMIN);
    hasPermissionMock.mockReturnValue(true);
    createAuditLogMock.mockResolvedValue(true);
    prismaMock.auditLog.findFirst.mockResolvedValue(null);
    prismaMock.auditLog.count.mockResolvedValue(1);
    prismaMock.auditLog.findMany.mockResolvedValue([
      {
        id: "log-1",
        createdAt: new Date("2026-12-06T08:00:00.000Z"),
        outcome: "SUCCESS",
        targetId: "advisor-health",
        detail: {
          title: "用户 13800138000 登录失败",
          type: "admin",
          ruleKey: "auth-failure",
          eventKey: "audit.auth_failure_burst",
          delivery: "sent",
          lines: ["- user@test.com / 1.2.3.4：5 次", "- 13800138000"],
        },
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
    expect(prismaMock.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("只查询 SYSTEM 的 admin_alert_sent，返回脱敏子集与分页", async () => {
    const res = await GET(request("?page=2&pageSize=10&type=admin&delivery=sent"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          action: "admin_alert_sent",
          actorType: "SYSTEM",
          AND: [
            { detail: { path: ["type"], equals: "admin" } },
            { detail: { path: ["delivery"], equals: "sent" } },
          ],
        },
        skip: 10,
        take: 10,
      })
    );

    expect(body.data.pagination).toEqual({ page: 2, pageSize: 10, total: 1, totalPages: 1 });
    expect(body.data.generatedAt).toEqual(expect.any(String));
    expect(body.data.items).toEqual([
      {
        id: "log-1",
        action: "admin_alert_sent",
        outcome: "SUCCESS",
        createdAt: "2026-12-06T08:00:00.000Z",
        title: "用户 138****8000 登录失败",
        type: "admin",
        ruleKey: "auth-failure",
        eventKey: "audit.auth_failure_burst",
        delivery: "sent",
        lines: ["- us***@test.com / 1.2.3.*：5 次", "- 138****8000"],
        linesRestricted: false,
        detailTruncated: false,
      },
    ]);
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "audit_log_view",
        detail: expect.objectContaining({ surface: "admin_alert_history" }),
      })
    );
  });

  it("缺少 audit:sensitive:read 时不返回 lines 并标记受限", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission !== "audit:sensitive:read";
    });

    const res = await GET(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.items[0].lines).toEqual([]);
    expect(body.data.items[0].linesRestricted).toBe(true);
    expect(body.data.items[0].title).toBe("用户 138****8000 登录失败");
  });

  it("按 UTC+8 日期范围过滤", async () => {
    const res = await GET(request("?startDate=2026-12-01&endDate=2026-12-07"));
    expect(res.status).toBe(200);

    const where = prismaMock.auditLog.findMany.mock.calls[0][0].where;
    expect(where.createdAt.gte).toEqual(new Date("2026-11-30T16:00:00.000Z"));
    expect(where.createdAt.lte).toEqual(new Date("2026-12-07T15:59:59.999Z"));
  });

  it("非法日期返回 400", async () => {
    const res = await GET(request("?startDate=not-a-date"));
    expect(res.status).toBe(400);
    expect(prismaMock.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("detail 被截断时返回截断标记与默认标题", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([
      {
        id: "log-truncated",
        createdAt: new Date("2026-12-06T09:00:00.000Z"),
        outcome: "SUCCESS",
        targetId: null,
        detail: { truncated: true, preview: "x".repeat(120) },
      },
    ]);

    const res = await GET(request());
    const body = await res.json();

    expect(body.data.items[0]).toEqual(
      expect.objectContaining({
        title: "管理端告警",
        lines: [],
        detailTruncated: true,
      })
    );
  });

  it("非法分页参数返回 400", async () => {
    const res = await GET(request("?page=0&pageSize=500"));
    expect(res.status).toBe(400);
    expect(prismaMock.auditLog.findMany).not.toHaveBeenCalled();
  });
});
