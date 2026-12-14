import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  const admin = {
    id: "admin-1",
    email: "admin@test.com",
    name: "Admin",
    role: "admin" as string,
    jti: "session-1",
    ver: 0,
  };
  const tx = {
    admin: { update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
    adminTotpRebind: {
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
  };
  return {
    admin,
    tx,
    prisma: {
      admin: { findUnique: vi.fn() },
      adminTotpRebind: {
        findFirst: vi.fn(),
        deleteMany: vi.fn(),
      },
      $transaction: vi.fn(),
    },
    verifyPassword: vi.fn(),
    verifyTOTP: vi.fn(),
    consumeBackupCode: vi.fn(),
    consumeOnce: vi.fn(),
    rateLimit: vi.fn(),
    beginAudit: vi.fn(),
    finishAudit: vi.fn(),
    signToken: vi.fn(),
    revokeStepUp: vi.fn(),
    revokeSubsite: vi.fn(),
  };
});

vi.mock("@/lib/auth", () => ({
  withAuth:
    (handler: (request: NextRequest, admin: typeof mocks.admin) => Promise<unknown>) =>
    (request: NextRequest) =>
      handler(request, mocks.admin),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: mocks.prisma,
  prisma: mocks.prisma,
}));

vi.mock("@/lib/password", () => ({
  verifyPassword: mocks.verifyPassword,
}));

vi.mock("@/lib/auth-security", () => ({
  checkAccountLockout: vi.fn().mockResolvedValue({ locked: false, remainingMinutes: 0 }),
  recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
  clearLoginAttempts: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/totp", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/totp")>();
  return {
    ...original,
    decryptTOTPSecret: vi.fn().mockReturnValue("current-secret"),
    verifyTOTP: mocks.verifyTOTP,
    generateTOTPSecret: vi.fn().mockReturnValue("NEW-SECRET"),
    generateTOTPQRCodeUrl: vi.fn().mockReturnValue("otpauth://new"),
    encryptTOTPSecret: vi.fn().mockReturnValue("encrypted-pending-secret"),
    generateBackupCodes: vi.fn().mockReturnValue(["NEW-CODE-1", "NEW-CODE-2"]),
    hashBackupCode: vi.fn((code: string) => `hash:${code}`),
  };
});

vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,qr") },
}));

vi.mock("@/lib/admin-backup-code", () => ({
  consumeAdminBackupCode: mocks.consumeBackupCode,
}));

vi.mock("@/lib/token-blacklist", () => ({
  consumeAccessTokenOnce: mocks.consumeOnce,
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: mocks.rateLimit,
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

vi.mock("@/lib/audit", () => ({
  beginAuditLog: mocks.beginAudit,
  finishAuditLog: mocks.finishAudit,
}));

vi.mock("@/lib/admin-step-up", () => ({
  revokeAllAdminStepUpGrants: mocks.revokeStepUp,
}));

vi.mock("@/lib/subsites-admin-session", () => ({
  revokeSubsiteAdminSessionsSafe: mocks.revokeSubsite,
}));

vi.mock("@/lib/jwt", () => ({
  signToken: mocks.signToken,
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST as startPOST } from "../start/route";
import { POST as verifyPOST } from "../verify/route";
import { POST as cancelPOST } from "../cancel/route";

function request(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const activeAdmin = {
  id: "admin-1",
  email: "admin@test.com",
  name: "Admin",
  role: "admin",
  status: "ACTIVE",
  deletedAt: null,
  password: "hashed-password",
  totpEnabled: true,
  totpSecret: "encrypted-current-secret",
  totpBackupCodes: JSON.stringify(["hash:OLD-CODE"]),
  tokenVersion: 0,
};

describe("TOTP rebind routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.admin.findUnique.mockResolvedValue(activeAdmin);
    mocks.prisma.adminTotpRebind.findFirst.mockResolvedValue({
      id: "rebind-1",
      encryptedSecret: "encrypted-pending-secret",
      backupCodes: JSON.stringify(["hash:NEW-CODE-1"]),
      tokenVersion: 0,
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.prisma.adminTotpRebind.deleteMany.mockResolvedValue({ count: 1 });
    mocks.prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mocks.tx) => Promise<unknown>) => fn(mocks.tx)
    );
    mocks.tx.admin.update.mockResolvedValue({ tokenVersion: 1 });
    mocks.tx.admin.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.admin.findUnique.mockImplementation(
      async (args: { select?: Record<string, boolean> }) =>
        args?.select?.status
          ? { status: "ACTIVE", deletedAt: null, totpEnabled: true, tokenVersion: 0 }
          : { tokenVersion: 1 }
    );
    mocks.tx.adminTotpRebind.deleteMany.mockResolvedValue({ count: 1 });
    mocks.tx.adminTotpRebind.create.mockResolvedValue({ id: "rebind-1" });
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.verifyTOTP.mockReturnValue(true);
    mocks.consumeBackupCode.mockResolvedValue({ ok: false, reason: "invalid" });
    mocks.consumeOnce.mockResolvedValue(true);
    mocks.rateLimit.mockResolvedValue({ success: true });
    mocks.beginAudit.mockResolvedValue("audit-1");
    mocks.finishAudit.mockResolvedValue(true);
    mocks.signToken.mockResolvedValue("session-token");
    mocks.revokeStepUp.mockResolvedValue(undefined);
    mocks.revokeSubsite.mockResolvedValue([]);
  });

  it("start 只创建 pending，不修改当前生效的 TOTP", async () => {
    const res = await startPOST(
      request("/api/admin/totp/rebind/start", {
        password: "pw",
        totpCode: "123456",
      }),
      undefined
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data).toMatchObject({
      rebindId: "rebind-1",
      secret: "NEW-SECRET",
      backupCodes: ["NEW-CODE-1", "NEW-CODE-2"],
    });
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(mocks.tx.admin.update).not.toHaveBeenCalled();
    expect(mocks.tx.admin.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.admin.findUnique).toHaveBeenCalledWith({
      where: { id: "admin-1" },
      select: { status: true, deletedAt: true, totpEnabled: true, tokenVersion: true },
    });
    expect(mocks.tx.adminTotpRebind.deleteMany).toHaveBeenCalledWith({
      where: { adminId: "admin-1" },
    });
    expect(mocks.tx.adminTotpRebind.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          adminId: "admin-1",
          encryptedSecret: "encrypted-pending-secret",
          backupCodes: JSON.stringify(["hash:NEW-CODE-1", "hash:NEW-CODE-2"]),
          tokenVersion: 0,
        }),
      })
    );
    expect(mocks.beginAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "admin_totp_rebind_started" })
    );
  });

  it("start 可使用当前备用码，并在同一事务中消费备用码", async () => {
    mocks.verifyTOTP.mockReturnValue(false);
    mocks.consumeBackupCode.mockResolvedValue({
      ok: true,
      remainingCodes: ["hash:OLD-CODE-2"],
    });

    const res = await startPOST(
      request("/api/admin/totp/rebind/start", {
        password: "pw",
        totpCode: "OLD-CODE",
      }),
      undefined
    );

    expect(res.status).toBe(200);
    expect(mocks.consumeBackupCode).toHaveBeenCalledWith(
      "admin-1",
      "OLD-CODE",
      activeAdmin.totpBackupCodes,
      mocks.tx
    );
    expect(mocks.tx.admin.update).not.toHaveBeenCalled();
    expect(mocks.tx.admin.updateMany).not.toHaveBeenCalled();
  });

  it("start 当前验证码错误时不创建 pending", async () => {
    mocks.verifyTOTP.mockReturnValue(false);
    mocks.consumeBackupCode.mockResolvedValue({ ok: false, reason: "invalid" });

    const res = await startPOST(
      request("/api/admin/totp/rebind/start", {
        password: "pw",
        totpCode: "000000",
      }),
      undefined
    );

    expect(res.status).toBe(401);
    expect(mocks.tx.adminTotpRebind.create).not.toHaveBeenCalled();
  });

  it("verify 成功后替换当前 secret、清除 pending 并递增 tokenVersion", async () => {
    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "654321",
      }),
      undefined
    );

    expect(res.status).toBe(200);
    expect(mocks.tx.adminTotpRebind.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "rebind-1",
        adminId: "admin-1",
        expiresAt: { gt: expect.any(Date) },
      },
    });
    expect(mocks.tx.admin.updateMany).toHaveBeenCalledWith({
      where: {
        id: "admin-1",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        tokenVersion: 0,
      },
      data: expect.objectContaining({
        totpSecret: "encrypted-pending-secret",
        totpBackupCodes: JSON.stringify(["hash:NEW-CODE-1"]),
        totpEnabled: true,
        totpResetRequired: false,
        tokenVersion: { increment: 1 },
      }),
    });
    expect(mocks.tx.admin.findUnique).toHaveBeenCalledWith({
      where: { id: "admin-1" },
      select: { tokenVersion: true },
    });
    expect(mocks.revokeStepUp).toHaveBeenCalledWith("admin-1");
    expect(mocks.revokeSubsite).toHaveBeenCalled();
    expect(mocks.beginAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "admin_totp_rebind_verified" })
    );
    expect(res.headers.get("set-cookie")).toContain("__Host-admin_token");
  });

  it("verify 新验证码错误时不替换正式因子", async () => {
    mocks.verifyTOTP.mockReturnValue(false);

    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "000000",
      }),
      undefined
    );

    expect(res.status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.tx.admin.update).not.toHaveBeenCalled();
    expect(mocks.tx.admin.updateMany).not.toHaveBeenCalled();
  });

  it("verify 账号状态或 tokenVersion 并发变化时拒绝替换", async () => {
    mocks.tx.admin.updateMany.mockResolvedValue({ count: 0 });

    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "123456",
      }),
      undefined
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ADMIN_STATE_CHANGED");
    expect(mocks.tx.admin.findUnique).not.toHaveBeenCalled();
  });

  it("start 账号 tokenVersion 并发变化时不创建 pending", async () => {
    mocks.tx.admin.findUnique.mockResolvedValue({
      status: "ACTIVE",
      deletedAt: null,
      totpEnabled: true,
      tokenVersion: 1,
    });

    const res = await startPOST(
      request("/api/admin/totp/rebind/start", {
        password: "pw",
        totpCode: "123456",
      }),
      undefined
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ADMIN_STATE_CHANGED");
    expect(mocks.tx.adminTotpRebind.create).not.toHaveBeenCalled();
    expect(mocks.tx.adminTotpRebind.deleteMany).not.toHaveBeenCalled();
  });

  it("verify pending 的 tokenVersion 已过期时拒绝并清理 pending", async () => {
    mocks.prisma.adminTotpRebind.findFirst.mockResolvedValue({
      id: "rebind-1",
      encryptedSecret: "encrypted-pending-secret",
      backupCodes: "[]",
      tokenVersion: 0,
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.prisma.admin.findUnique.mockResolvedValue({ ...activeAdmin, tokenVersion: 1 });

    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "123456",
      }),
      undefined
    );

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("TOTP_REBIND_STALE");
    expect(mocks.prisma.adminTotpRebind.deleteMany).toHaveBeenCalledWith({
      where: { id: "rebind-1", adminId: "admin-1" },
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("verify 过期 pending 返回 410 并清理 pending", async () => {
    mocks.prisma.adminTotpRebind.findFirst.mockResolvedValue({
      id: "rebind-1",
      encryptedSecret: "encrypted-pending-secret",
      backupCodes: "[]",
      tokenVersion: 0,
      expiresAt: new Date(Date.now() - 1_000),
    });

    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "123456",
      }),
      undefined
    );

    expect(res.status).toBe(410);
    expect(mocks.prisma.adminTotpRebind.deleteMany).toHaveBeenCalledWith({
      where: { id: "rebind-1", adminId: "admin-1" },
    });
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("verify 并发竞争时只允许一个请求完成替换", async () => {
    mocks.tx.adminTotpRebind.deleteMany.mockResolvedValue({ count: 0 });

    const res = await verifyPOST(
      request("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "123456",
      }),
      undefined
    );

    expect(res.status).toBe(409);
    expect(mocks.tx.admin.findUnique).not.toHaveBeenCalled();
  });

  it("cancel 只删除当前管理员的 pending", async () => {
    const res = await cancelPOST(
      request("/api/admin/totp/rebind/cancel", { rebindId: "rebind-1" }),
      undefined
    );

    expect(res.status).toBe(200);
    expect(mocks.prisma.adminTotpRebind.deleteMany).toHaveBeenCalledWith({
      where: { id: "rebind-1", adminId: "admin-1" },
    });
  });
});
