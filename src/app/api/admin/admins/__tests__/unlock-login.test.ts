import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  admin: { id: "owner-1", email: "owner@test.com", name: "Owner", role: "owner", jti: "jti-1" },
  rateLimit: vi.fn(),
  csrf: vi.fn(),
  stepUp: vi.fn(),
  beginAudit: vi.fn(),
  finishAudit: vi.fn(),
  checkLockout: vi.fn(),
  clearLockout: vi.fn(),
  failedIps: vi.fn(),
  clearRateLimit: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  withAuth: (handler: (...args: unknown[]) => unknown) => (request: unknown, context: unknown) =>
    handler(request, mocks.admin, context),
  checkAdminRateLimit: (...args: unknown[]) => mocks.rateLimit(...args),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: (...args: unknown[]) => mocks.csrf(...args),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: (...args: unknown[]) => mocks.stepUp(...args),
}));
vi.mock("@/lib/audit", () => ({
  beginAuditLog: (...args: unknown[]) => mocks.beginAudit(...args),
  finishAuditLog: (...args: unknown[]) => mocks.finishAudit(...args),
  finishAuditLogTx: (_tx: unknown, ...args: unknown[]) => mocks.finishAudit(...args),
}));
vi.mock("@/lib/admin-lockout", () => ({
  checkAdminLockout: (...args: unknown[]) => mocks.checkLockout(...args),
  clearAdminLoginLockout: (...args: unknown[]) => mocks.clearLockout(...args),
  getRecentAdminFailedIps: (...args: unknown[]) => mocks.failedIps(...args),
}));
vi.mock("@/lib/ratelimit", () => ({
  clearRateLimit: (...args: unknown[]) => mocks.clearRateLimit(...args),
}));
vi.mock("@/lib/prisma", () => {
  const prisma: {
    admin: { findFirst: typeof mocks.findFirst };
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  } = {
    admin: { findFirst: mocks.findFirst },
    $transaction: (fn) => fn(prisma),
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../[id]/unlock-login/route";

const TARGET_ID = "clx0000000000000000000001";
const context = { params: Promise.resolve({ id: TARGET_ID }) };

function request() {
  return new NextRequest(`http://localhost/api/admin/admins/${TARGET_ID}/unlock-login`, {
    method: "POST",
  });
}

describe("POST /api/admin/admins/[id]/unlock-login", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admin.id = "owner-1";
    mocks.admin.role = "owner";
    mocks.rateLimit.mockResolvedValue(null);
    mocks.csrf.mockReturnValue(true);
    mocks.stepUp.mockResolvedValue(null);
    mocks.beginAudit.mockResolvedValue("audit-1");
    mocks.finishAudit.mockResolvedValue(true);
    mocks.checkLockout.mockResolvedValue({ locked: true, remainingMinutes: 20 });
    mocks.clearLockout.mockResolvedValue(5);
    mocks.failedIps.mockResolvedValue(["1.2.3.4"]);
    mocks.clearRateLimit.mockResolvedValue(1);
    mocks.findFirst.mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "ops",
      status: "ACTIVE",
      permissions: [],
    });
  });

  it("owner 可解除管理员登录锁定并写审计", async () => {
    const res = await POST(request(), context);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({
      unlocked: true,
      wasLocked: true,
      clearedAttempts: 5,
      clearedLoginRateLimitBuckets: 1,
      clearedTotpRateLimit: true,
    });
    expect(mocks.clearLockout).toHaveBeenCalledWith("target@test.com", expect.anything());
    expect(mocks.clearRateLimit).toHaveBeenCalledWith("1.2.3.4", "admin-login");
    expect(mocks.clearRateLimit).toHaveBeenCalledWith("totp:target@test.com", "admin-totp");
    expect(mocks.beginAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "unlock_admin_login",
        targetId: TARGET_ID,
        targetLabel: "Target (target@test.com)",
        detail: expect.objectContaining({
          targetEmail: "target@test.com",
          targetName: "Target",
          targetRole: "ops",
          targetStatus: "ACTIVE",
          wasLocked: true,
          remainingMinutesBefore: 20,
        }),
      })
    );
    expect(mocks.finishAudit).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({
        unlocked: true,
        clearedAttempts: 5,
        clearedLoginRateLimitBuckets: 1,
        clearedTotpRateLimit: true,
      })
    );
  });

  it("当前未锁定时返回提示且不清理任何记录或限流桶", async () => {
    mocks.checkLockout.mockResolvedValue({ locked: false, remainingMinutes: 0 });

    const res = await POST(request(), context);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.unlocked).toBe(false);
    expect(body.data.message).toContain("未处于登录锁定");
    expect(mocks.clearLockout).not.toHaveBeenCalled();
    expect(mocks.clearRateLimit).not.toHaveBeenCalled();
    expect(mocks.beginAudit).not.toHaveBeenCalled();
  });

  it("缺少 admins:write 权限返回 403", async () => {
    mocks.admin.role = "hr";

    const res = await POST(request(), context);

    expect(res.status).toBe(403);
    expect(mocks.clearLockout).not.toHaveBeenCalled();
  });

  it("非 owner 不能解除 owner 账号的登录锁定", async () => {
    mocks.admin.role = "admin";
    mocks.findFirst.mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      name: "Owner 2",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
    });

    const res = await POST(request(), context);

    expect(res.status).toBe(403);
    expect(mocks.clearLockout).not.toHaveBeenCalled();
  });

  it("目标管理员不存在返回 404", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const res = await POST(request(), context);

    expect(res.status).toBe(404);
  });

  it("CSRF 校验失败返回 403", async () => {
    mocks.csrf.mockReturnValue(false);

    const res = await POST(request(), context);

    expect(res.status).toBe(403);
    expect(mocks.clearLockout).not.toHaveBeenCalled();
  });

  it("审计不可用时拒绝执行解锁", async () => {
    mocks.beginAudit.mockResolvedValue(null);

    const res = await POST(request(), context);

    expect(res.status).toBe(503);
    expect(mocks.clearLockout).not.toHaveBeenCalled();
  });

  it("step-up 未通过时不执行解锁", async () => {
    mocks.stepUp.mockResolvedValue(
      NextResponse.json({ success: false, error: { code: "TOTP_REQUIRED" } }, { status: 400 })
    );

    const res = await POST(request(), context);

    expect(res.status).toBe(400);
    expect(mocks.clearLockout).not.toHaveBeenCalled();
    expect(mocks.beginAudit).not.toHaveBeenCalled();
  });
});
