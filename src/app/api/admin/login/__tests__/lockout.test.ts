/**
 * 管理员登录账户级锁定窗口测试
 * checkAdminLockout（lib/admin-lockout.ts，供 POST /api/admin/login 使用）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    loginAttempt: {
      count: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
  };
  return { prisma, default: prisma };
});

vi.mock("@/lib/auth-security", () => ({
  hashIdentifier: (id: string) => `hashed:${id}`,
}));

import { checkAdminLockout } from "@/lib/admin-lockout";
import { prisma } from "@/lib/prisma";

const mockFindMany = prisma.loginAttempt.findMany as ReturnType<typeof vi.fn>;

function failuresAgo(minutes: number[]) {
  // 与数据库 orderBy createdAt desc 一致：最近发生的失败在前
  return [...minutes]
    .sort((a, b) => a - b)
    .map((minutesAgo) => ({
      createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
    }));
}

describe("checkAdminLockout 锁定窗口", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("5 次失败发生在 16 分钟前（15min 计数窗口外、30min 锁定周期内）：仍应锁定", async () => {
    mockFindMany.mockResolvedValue(failuresAgo([16, 17, 18, 19, 20]));

    const result = await checkAdminLockout("admin@test.com");

    expect(result.locked).toBe(true);
    expect(result.remainingMinutes).toBe(14);
  });

  it("早期失败滑出计数窗口后，锁定期限内不得提前解锁", async () => {
    // 5 次失败分布跨度 28 分钟；最新一次 2 分钟前，仍在 30 分钟锁定期内
    mockFindMany.mockResolvedValue(failuresAgo([30, 23, 16, 9, 2]));

    const result = await checkAdminLockout("admin@test.com");

    expect(result.locked).toBe(true);
    expect(result.remainingMinutes).toBe(28);
  });

  it("失败记录不足阈值：不锁定", async () => {
    mockFindMany.mockResolvedValue(failuresAgo([1, 2, 3, 4]));

    const result = await checkAdminLockout("admin@test.com");

    expect(result.locked).toBe(false);
    expect(result.remainingMinutes).toBe(0);
  });

  it("失败记录全部早于 30 分钟：不锁定", async () => {
    mockFindMany.mockResolvedValue(failuresAgo([31, 32, 33, 34, 35]));

    const result = await checkAdminLockout("admin@test.com");

    expect(result.locked).toBe(false);
    expect(result.remainingMinutes).toBe(0);
  });

  it("窗口内计数达阈值但最近一次失败已超过 30 分钟：锁定已过期，放行", async () => {
    mockFindMany.mockResolvedValue(failuresAgo([31, 32, 33, 34, 35]));

    const result = await checkAdminLockout("admin@test.com");

    expect(result.locked).toBe(false);
  });
});
