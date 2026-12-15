import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    loginAttempt: {
      findMany: mocks.findMany,
      deleteMany: mocks.deleteMany,
    },
  };
  return { prisma, default: prisma };
});

vi.mock("@/lib/auth-security", () => ({
  hashIdentifier: (identifier: string) => `hashed:${identifier}`,
}));

import {
  clearAdminLoginLockout,
  getAdminLockoutStatuses,
  getRecentAdminFailedIps,
} from "../admin-lockout";

function failuresAgo(minutes: number[]) {
  return [...minutes]
    .sort((a, b) => a - b)
    .map((value) => ({
      createdAt: new Date(Date.now() - value * 60 * 1000),
    }));
}

describe("admin-lockout 批量状态与解锁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("批量返回各管理员登录锁定状态（邮箱大小写归一化）", async () => {
    mocks.findMany.mockResolvedValue([
      ...failuresAgo([2, 3, 4, 5, 6]).map((item) => ({
        identifier: "hashed:locked@test.com",
        createdAt: item.createdAt,
      })),
      ...failuresAgo([2, 3, 4]).map((item) => ({
        identifier: "hashed:free@test.com",
        createdAt: item.createdAt,
      })),
    ]);

    const statuses = await getAdminLockoutStatuses(["LOCKED@test.com", "free@test.com"]);

    expect(statuses.get("locked@test.com")?.locked).toBe(true);
    expect(statuses.get("locked@test.com")?.remainingMinutes).toBeGreaterThan(20);
    expect(statuses.get("free@test.com")?.locked).toBe(false);
  });

  it("查询最近失败登录 IP 并去重、过滤空值", async () => {
    mocks.findMany.mockResolvedValue([
      { ipAddress: "1.2.3.4" },
      { ipAddress: "1.2.3.4" },
      { ipAddress: null },
      { ipAddress: "5.6.7.8" },
    ]);

    const ips = await getRecentAdminFailedIps("OPS@Example.com");

    expect(ips).toEqual(["1.2.3.4", "5.6.7.8"]);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          identifier: "hashed:ops@example.com",
          type: "admin",
          success: false,
        }),
      })
    );
  });

  it("清除管理员登录失败记录时按 admin 类型与规范化邮箱匹配", async () => {
    mocks.deleteMany.mockResolvedValue({ count: 5 });

    const cleared = await clearAdminLoginLockout(" OPS@Example.com ");

    expect(cleared).toBe(5);
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "hashed:ops@example.com", type: "admin", success: false },
    });
  });
});
