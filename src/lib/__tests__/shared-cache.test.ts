import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockFindUnique, mockUpsert, mockDeleteMany, mockQueryRaw, prismaMock } = vi.hoisted(() => {
  const mockFindUnique = vi.fn();
  const mockUpsert = vi.fn();
  const mockDeleteMany = vi.fn();
  const mockQueryRaw = vi.fn();
  const txMock = {
    sharedCacheEntry: { findUnique: mockFindUnique, upsert: mockUpsert },
    $queryRaw: mockQueryRaw,
  };
  const prismaMock = {
    sharedCacheEntry: {
      findUnique: mockFindUnique,
      upsert: mockUpsert,
      deleteMany: mockDeleteMany,
    },
    $transaction: vi.fn(async (fn: (tx: typeof txMock) => unknown) => fn(txMock)),
    $queryRaw: mockQueryRaw,
  };
  return { mockFindUnique, mockUpsert, mockDeleteMany, mockQueryRaw, txMock, prismaMock };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { deleteSharedCacheEntry, getOrRefreshSharedToken } from "@/lib/shared-cache";

function entry(value: string, ttlMs = 60_000) {
  return { value, expiresAt: Date.now() + ttlMs };
}

describe("shared-cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue(null);
    mockQueryRaw.mockResolvedValue([{ locked: true }]);
    mockUpsert.mockResolvedValue(undefined);
    mockDeleteMany.mockResolvedValue({ count: 1 });
  });

  it("共享缓存有效时直接返回，不触发刷新", async () => {
    mockFindUnique.mockResolvedValue({
      value: "cached-token",
      expiresAt: new Date(Date.now() + 60_000),
    });

    const refresh = vi.fn();
    const result = await getOrRefreshSharedToken({ key: "k1", refresh });

    expect(result.value).toBe("cached-token");
    expect(refresh).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("缓存过期时加锁刷新并写回共享缓存", async () => {
    mockFindUnique.mockResolvedValue({ value: "old", expiresAt: new Date(Date.now() - 1000) });
    const refresh = vi.fn().mockResolvedValue(entry("new-token"));

    const result = await getOrRefreshSharedToken({ key: "k2", refresh });

    expect(result.value).toBe("new-token");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mockQueryRaw).toHaveBeenCalled(); // advisory lock
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "k2" } }));
  });

  it("锁内 double-check 发现其他实例已刷新时直接复用，不重复调用供应商", async () => {
    // 第一次直读：过期；锁内第二次读：已是新值
    mockFindUnique
      .mockResolvedValueOnce({ value: "old", expiresAt: new Date(Date.now() - 1000) })
      .mockResolvedValueOnce({
        value: "fresh-from-peer",
        expiresAt: new Date(Date.now() + 60_000),
      });
    const refresh = vi.fn();

    const result = await getOrRefreshSharedToken({ key: "k3", refresh });

    expect(result.value).toBe("fresh-from-peer");
    expect(refresh).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("锁被占用时轮询等待其他实例的刷新结果", async () => {
    mockQueryRaw.mockResolvedValue([{ locked: false }]);
    mockFindUnique
      .mockResolvedValueOnce(null) // 直读未命中
      .mockResolvedValueOnce({ value: "peer-token", expiresAt: new Date(Date.now() + 60_000) }); // 轮询命中
    const refresh = vi.fn();

    const result = await getOrRefreshSharedToken({ key: "k4", refresh });

    expect(result.value).toBe("peer-token");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("数据库读取异常时回退为直接刷新，不向外抛错", async () => {
    mockFindUnique.mockRejectedValue(new Error("db down"));
    const refresh = vi.fn().mockResolvedValue(entry("fallback-token"));

    const result = await getOrRefreshSharedToken({ key: "k5", refresh });

    expect(result.value).toBe("fallback-token");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("deleteSharedCacheEntry 删除共享记录，异常仅记录不抛出", async () => {
    await expect(deleteSharedCacheEntry("k6")).resolves.toBeUndefined();
    expect(mockDeleteMany).toHaveBeenCalledWith({ where: { key: "k6" } });

    mockDeleteMany.mockRejectedValueOnce(new Error("db down"));
    await expect(deleteSharedCacheEntry("k6")).resolves.toBeUndefined();
  });
});
