/**
 * SSO 概览统计与 Scope 列表路由测试
 * GET /api/admin/oauth/stats
 * GET /api/admin/oauth/scopes
 *
 * 覆盖：
 * - stats：非 owner 403 / 限流 429 / 月度聚合口径（活跃计数、成功率样本量、
 *   事件分组、Client 维度、近 7 日趋势、最近失败）/ refresh 绕过缓存
 * - scopes：未认证 401 / 返回 SUPPORTED_SCOPES 动态列表
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { getUtc8DateKey } from "@/lib/timezone";

// ============================================
// vi.hoisted 共享 mock
// ============================================

const { mockVerifyAuth, mockCheckAdminRateLimit, prismaMock } = vi.hoisted(() => {
  const createMockModel = () => ({
    findMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    mockVerifyAuth: vi.fn(),
    mockCheckAdminRateLimit: vi.fn(),
    prismaMock: {
      oAuthClient: createMockModel(),
      oAuthSession: createMockModel(),
      refreshToken: createMockModel(),
      ssoAuditEvent: createMockModel(),
      $queryRaw: vi.fn(),
    },
  };
});

// ============================================
// Mock 模块
// ============================================

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));

vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  checkAdminRateLimit: (...args: unknown[]) => mockCheckAdminRateLimit(...args),
  verifyUserAuth: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 99, reset: 99999, limit: 30 }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn(), log: vi.fn() },
  logError: vi.fn(),
}));

// ============================================
// 工具函数
// ============================================

function createRequest(path: string) {
  return new NextRequest(new URL(path, "http://localhost:3000"));
}

const OWNER = { id: "admin-owner-1", email: "owner@test.com", name: "Owner", role: "owner" };

// ============================================
// 测试套件
// ============================================

describe("GET /api/admin/oauth/stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue(OWNER);
    mockCheckAdminRateLimit.mockResolvedValue(null);
  });

  it("非 owner 角色应返回 403", async () => {
    mockVerifyAuth.mockResolvedValue({ id: "a2", email: "a@t.com", name: "A", role: "admin" });
    const { GET } = await import("@/app/api/admin/oauth/stats/route");
    const res = await GET(createRequest("/api/admin/oauth/stats"));
    expect(res.status).toBe(403);
  });

  it("限流触发应返回 429", async () => {
    mockCheckAdminRateLimit.mockResolvedValue(
      NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
        { status: 429 }
      )
    );
    const { GET } = await import("@/app/api/admin/oauth/stats/route");
    const res = await GET(createRequest("/api/admin/oauth/stats"));
    expect(res.status).toBe(429);
  });

  it("月度聚合：活跃计数、成功率样本量、事件分布、Client 维度与趋势", async () => {
    const todayKey = getUtc8DateKey();
    const lastFailureAt = new Date("2026-12-12T08:00:00.000Z");

    prismaMock.oAuthClient.findMany.mockResolvedValue([
      { clientId: "client-1", name: "App One", isActive: true },
      { clientId: "client-2", name: "App Two", isActive: true },
      { clientId: "client-3", name: "App Three", isActive: true },
    ]);
    prismaMock.oAuthSession.groupBy.mockResolvedValue([
      { clientId: "client-1", _count: { _all: 7 } },
    ]);
    prismaMock.refreshToken.count.mockResolvedValue(5);
    // ssoAuditEvent.count 依次：today / week
    prismaMock.ssoAuditEvent.count.mockResolvedValueOnce(10).mockResolvedValueOnce(40);
    prismaMock.ssoAuditEvent.groupBy.mockResolvedValue([
      {
        clientId: "client-1",
        event: "token",
        success: true,
        _count: { _all: 60 },
        _max: { createdAt: new Date("2026-12-10T08:00:00.000Z") },
      },
      {
        clientId: "client-1",
        event: "authorize",
        success: true,
        _count: { _all: 32 },
        _max: { createdAt: new Date("2026-12-11T08:00:00.000Z") },
      },
      {
        clientId: "client-1",
        event: "authorize",
        success: false,
        _count: { _all: 8 },
        _max: { createdAt: lastFailureAt },
      },
    ]);
    prismaMock.ssoAuditEvent.findMany.mockResolvedValue([
      {
        id: "failure-1",
        event: "authorize",
        clientId: "client-1",
        clientName: "App One",
        createdAt: lastFailureAt,
      },
    ]);
    prismaMock.$queryRaw.mockResolvedValue([
      { day: todayKey, success: BigInt(10), failed: BigInt(2) },
    ]);

    const { GET } = await import("@/app/api/admin/oauth/stats/route");
    const res = await GET(createRequest("/api/admin/oauth/stats"));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.activeClients).toBe(3);
    expect(data.data.activeSessions).toBe(7);
    expect(data.data.activeRefreshTokens).toBe(5);
    expect(data.data.events).toEqual({ today: 10, thisWeek: 40, thisMonth: 100 });
    expect(data.data.successRate).toBe(80);
    expect(data.data.authorize).toEqual({ total: 40, failed: 8 });
    expect(data.data.failedEventsThisMonth).toBe(8);
    expect(data.data.eventsByType).toEqual({ token: 60, authorize: 40 });
    expect(data.data.monthStart).toMatch(/^\d{4}-\d{2}-01$/);
    expect(data.data.daily).toHaveLength(7);
    expect(data.data.daily.at(-1)).toEqual({ day: todayKey, success: 10, failed: 2 });
    expect(data.data.clients).toEqual([
      {
        clientId: "client-1",
        clientName: "App One",
        eventsThisMonth: 100,
        authorizeTotal: 40,
        authorizeFailed: 8,
        successRate: 80,
        activeSessions: 7,
        lastEventAt: lastFailureAt.toISOString(),
      },
    ]);
    expect(data.data.recentFailures).toEqual([
      {
        id: "failure-1",
        event: "authorize",
        clientId: "client-1",
        clientName: "App One",
        createdAt: lastFailureAt.toISOString(),
      },
    ]);

    // 活跃会话按未撤销 + 未过期过滤（与会话管理页口径一致）
    expect(prismaMock.oAuthSession.groupBy).toHaveBeenCalledWith({
      by: ["clientId"],
      where: { revokedAt: null, expiresAt: { gt: expect.any(Date) } },
      _count: { _all: true },
    });
    expect(prismaMock.refreshToken.count).toHaveBeenCalledWith({
      where: { revokedAt: null, expiresAt: { gt: expect.any(Date) }, clientId: { not: null } },
    });
  });

  it("本月无事件时成功率返回 null，趋势按 7 天补零", async () => {
    prismaMock.oAuthClient.findMany.mockResolvedValue([
      { clientId: "client-1", name: "App One", isActive: true },
    ]);
    prismaMock.oAuthSession.groupBy.mockResolvedValue([
      { clientId: "client-1", _count: { _all: 2 } },
    ]);
    prismaMock.refreshToken.count.mockResolvedValue(0);
    prismaMock.ssoAuditEvent.count.mockResolvedValue(0);
    prismaMock.ssoAuditEvent.groupBy.mockResolvedValue([]);
    prismaMock.ssoAuditEvent.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);

    const { GET } = await import("@/app/api/admin/oauth/stats/route");
    const res = await GET(createRequest("/api/admin/oauth/stats"));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.successRate).toBeNull();
    expect(data.data.authorize).toEqual({ total: 0, failed: 0 });
    expect(data.data.failedEventsThisMonth).toBe(0);
    expect(data.data.daily).toHaveLength(7);
    expect(
      data.data.daily.every((point: { success: number; failed: number }) => {
        return point.success === 0 && point.failed === 0;
      })
    ).toBe(true);
    // 本月无事件但仍有活跃会话的 Client 也要出现在运行状况中
    expect(data.data.clients).toEqual([
      {
        clientId: "client-1",
        clientName: "App One",
        eventsThisMonth: 0,
        authorizeTotal: 0,
        authorizeFailed: 0,
        successRate: null,
        activeSessions: 2,
        lastEventAt: null,
      },
    ]);
  });

  it("refresh=1 仍应返回同一数据结构", async () => {
    prismaMock.oAuthClient.findMany.mockResolvedValue([]);
    prismaMock.oAuthSession.groupBy.mockResolvedValue([]);
    prismaMock.refreshToken.count.mockResolvedValue(0);
    prismaMock.ssoAuditEvent.count.mockResolvedValue(0);
    prismaMock.ssoAuditEvent.groupBy.mockResolvedValue([]);
    prismaMock.ssoAuditEvent.findMany.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValue([]);

    const { GET } = await import("@/app/api/admin/oauth/stats/route");
    const res = await GET(createRequest("/api/admin/oauth/stats?refresh=1"));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.events).toEqual({ today: 0, thisWeek: 0, thisMonth: 0 });
    expect(res.headers.get("cache-control")).toBe("no-store, private");
  });
});

describe("GET /api/admin/oauth/scopes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue(OWNER);
    mockCheckAdminRateLimit.mockResolvedValue(null);
  });

  it("未认证应返回 401", async () => {
    mockVerifyAuth.mockResolvedValue(null);
    const { GET } = await import("@/app/api/admin/oauth/scopes/route");
    const res = await GET(createRequest("/api/admin/oauth/scopes"));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHORIZED");
  });

  it("返回服务端动态 scope 列表（与 SUPPORTED_SCOPES 同步）", async () => {
    const { GET } = await import("@/app/api/admin/oauth/scopes/route");
    const res = await GET(createRequest("/api/admin/oauth/scopes"));
    const data = await res.json();

    expect(res.status).toBe(200);
    const values = data.data.scopes.map((s: { value: string }) => s.value);
    expect(values).toEqual([
      "openid",
      "profile",
      "phone",
      "membership",
      "birthday",
      "profile:write",
      "security:manage",
      "phone:write",
      "account:delete",
      "password:write",
    ]);
    // 每项带 label/desc，供管理端 Wizard 渲染
    expect(data.data.scopes[0]).toHaveProperty("label");
    expect(data.data.scopes[0]).toHaveProperty("desc");
  });
});
