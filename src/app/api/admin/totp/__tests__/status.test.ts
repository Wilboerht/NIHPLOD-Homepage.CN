import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  admin: {
    id: "admin-1",
    email: "admin@test.com",
    name: "Admin",
    role: "admin" as string,
    jti: "session-1",
    ver: 0,
  },
  findUnique: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  withAuth:
    (handler: (request: NextRequest, admin: typeof mocks.admin) => Promise<unknown>) =>
    (request: NextRequest) =>
      handler(request, mocks.admin),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    admin: { findUnique: mocks.findUnique },
    adminTotpRebind: { deleteMany: vi.fn() },
    auditLog: { findFirst: vi.fn() },
  };
  return { default: prisma, prisma };
});

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET } from "../status/route";

const enabledAt = new Date("2026-12-01T10:00:00.000Z");

describe("GET /api/admin/totp/status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("返回未完成更换状态但不泄露 pending secret", async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    mocks.findUnique.mockResolvedValue({
      totpEnabled: true,
      totpSecret: "encrypted-secret",
      totpResetRequired: false,
      totpEnabledAt: enabledAt,
      totpBackupCodes: JSON.stringify(["hash-1", "hash-2"]),
      tokenVersion: 0,
      totpRebind: { id: "rebind-1", tokenVersion: 0, expiresAt },
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/totp/status"), undefined);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toMatchObject({
      totpEnabled: true,
      totpEnabledAt: enabledAt.toISOString(),
      backupCodesRemaining: 2,
      rebindPending: true,
      rebindId: "rebind-1",
      rebindExpiresAt: expiresAt.toISOString(),
    });
    expect(JSON.stringify(body)).not.toContain("encryptedSecret");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("pending 过期后不再报告 rebindPending", async () => {
    mocks.findUnique.mockResolvedValue({
      totpEnabled: true,
      totpSecret: "encrypted-secret",
      totpResetRequired: false,
      totpEnabledAt: enabledAt,
      totpBackupCodes: null,
      tokenVersion: 0,
      totpRebind: { id: "rebind-1", tokenVersion: 0, expiresAt: new Date(Date.now() - 1_000) },
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/totp/status"), undefined);
    const body = await res.json();

    expect(body.data.rebindPending).toBe(false);
    expect(body.data.rebindId).toBeNull();
    expect(body.data.rebindExpiresAt).toBeNull();
  });

  it("tokenVersion 变化后隐藏旧的 pending", async () => {
    mocks.findUnique.mockResolvedValue({
      totpEnabled: true,
      totpSecret: "encrypted-secret",
      totpResetRequired: false,
      totpEnabledAt: enabledAt,
      totpBackupCodes: null,
      tokenVersion: 2,
      totpRebind: { id: "rebind-1", tokenVersion: 1, expiresAt: new Date(Date.now() + 60_000) },
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/totp/status"), undefined);
    const body = await res.json();

    expect(body.data.rebindPending).toBe(false);
    expect(body.data.rebindId).toBeNull();
    expect(body.data.rebindExpiresAt).toBeNull();
  });
});
