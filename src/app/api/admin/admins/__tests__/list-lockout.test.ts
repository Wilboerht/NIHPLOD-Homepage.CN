import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  admin: { id: "owner-1", email: "owner@test.com", name: "Owner", role: "owner" },
  findMany: vi.fn(),
  count: vi.fn(),
  rateLimit: vi.fn(),
  lockouts: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  withAuth: (handler: (...args: unknown[]) => unknown) => (request: unknown, context: unknown) =>
    handler(request, mocks.admin, context),
  checkAdminRateLimit: (...args: unknown[]) => mocks.rateLimit(...args),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: () => true,
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));
vi.mock("@/lib/password", () => ({
  hashPassword: vi.fn(),
  passwordSchema: { optional: () => ({}) },
}));
vi.mock("@/lib/audit", () => ({
  beginAuditLog: vi.fn(),
  finishAuditLog: vi.fn(),
}));
vi.mock("@/lib/request-body", () => ({
  parseAdminJsonBody: vi.fn(),
}));
vi.mock("@/lib/admin-lockout", () => ({
  getAdminLockoutStatuses: (...args: unknown[]) => mocks.lockouts(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: {
    error: vi.fn(),
    warn: (...args: unknown[]) => mocks.warn(...args),
    info: vi.fn(),
    debug: vi.fn(),
    log: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    admin: {
      findMany: (...args: unknown[]) => mocks.findMany(...args),
      count: (...args: unknown[]) => mocks.count(...args),
    },
  };
  return { prisma, default: prisma };
});

import { GET } from "../route";

function request() {
  return new NextRequest("http://localhost/api/admin/admins", { method: "GET" });
}

const baseAdmin = {
  id: "admin-2",
  email: "Ops@Example.com",
  name: "运营",
  role: "ops",
  permissions: [],
  status: "ACTIVE",
  totpEnabled: false,
  totpResetRequired: false,
  lastLoginAt: null,
  createdAt: new Date("2026-11-01T10:00:00.000Z"),
  updatedAt: new Date("2026-11-01T10:00:00.000Z"),
};

describe("GET /api/admin/admins 登录锁定状态", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockResolvedValue(null);
    mocks.findMany.mockResolvedValue([baseAdmin]);
    mocks.count.mockResolvedValue(1);
    mocks.lockouts.mockResolvedValue(
      new Map([["ops@example.com", { locked: true, remainingMinutes: 12 }]])
    );
  });

  it("返回管理员登录锁定状态并使用规范化邮箱匹配", async () => {
    const res = await GET(request(), {});
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.admins[0]).toMatchObject({
      loginLocked: true,
      loginLockoutRemainingMinutes: 12,
    });
    expect(mocks.lockouts).toHaveBeenCalledWith(["Ops@Example.com"]);
  });

  it("锁定状态查询失败时降级为未锁定且列表仍返回 200", async () => {
    mocks.lockouts.mockRejectedValue(new Error("db down"));

    const res = await GET(request(), {});
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.admins[0]).toMatchObject({
      loginLocked: false,
      loginLockoutRemainingMinutes: 0,
    });
    expect(mocks.warn).toHaveBeenCalled();
  });
});
