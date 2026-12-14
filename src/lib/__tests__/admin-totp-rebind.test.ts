import { describe, expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ deleteMany: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: { adminTotpRebind: { deleteMany: mocks.deleteMany } },
}));

import {
  ADMIN_TOTP_REBIND_TTL_SECONDS,
  adminTotpRebindExpiresAt,
  cleanupExpiredAdminTotpRebinds,
  isAdminTotpRebindActive,
} from "../admin-totp-rebind";

describe("admin TOTP rebind helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("按配置 TTL 计算过期时间", () => {
    const now = Date.UTC(2026, 11, 14, 10, 0, 0);
    expect(adminTotpRebindExpiresAt(now).getTime()).toBe(
      now + ADMIN_TOTP_REBIND_TTL_SECONDS * 1000
    );
  });

  it("只把未过期的 pending 视为 active", () => {
    const now = Date.UTC(2026, 11, 14, 10, 0, 0);
    expect(isAdminTotpRebindActive({ expiresAt: new Date(now + 1_000) }, now)).toBe(true);
    expect(isAdminTotpRebindActive({ expiresAt: new Date(now) }, now)).toBe(false);
    expect(isAdminTotpRebindActive(null, now)).toBe(false);
  });

  it("清理过期 pending 并返回清理数量", async () => {
    mocks.deleteMany.mockResolvedValue({ count: 2 });
    const now = new Date("2026-12-14T10:00:00.000Z");

    await expect(cleanupExpiredAdminTotpRebinds(now)).resolves.toBe(2);
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lte: now } } });
  });
});
