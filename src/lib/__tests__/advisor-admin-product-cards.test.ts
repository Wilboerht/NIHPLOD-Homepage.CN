import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: { product: { findMany } },
}));

vi.mock("@/lib/site-url", () => ({ SITE_URL: "https://nihplod.cn" }));

import { buildAdminProductCards } from "@/lib/advisor-admin-product-cards";

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    name: "净透温和洁面慕斯",
    price: 680,
    capacity: "100 ml",
    description: "<p>温和清洁</p>",
    usage: "<p>取适量使用</p>",
    benefits: ["温和清洁"],
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    category: { name: "洁面" },
    images: [{ url: "/uploads/products/cleanser.webp" }],
    purchaseLinks: [
      {
        platformKey: "tmall",
        platform: "自定义平台",
        url: "https://detail.tmall.com/item.htm?id=1",
      },
    ],
    ...overrides,
  };
}

describe("buildAdminProductCards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("从主站产品生成安全卡片并保持选择顺序", async () => {
    findMany.mockResolvedValue([
      product(),
      product({ id: "p2", name: "恒采修护面霜", category: { name: "面霜" } }),
    ]);
    const cards = await buildAdminProductCards(["p2", "p1"]);
    expect(cards?.items.map((item) => item.id)).toEqual(["p2", "p1"]);
    expect(cards?.items[1].image).toBe(
      "https://nihplod.cn/uploads/products/cleanser.webp"
    );
    expect(cards?.items[1].price).toBe("680");
    expect(cards?.items[1].purchaseLinks?.[0].platform).toBe("天猫国际");
  });

  it("无有效产品时返回 null", async () => {
    findMany.mockResolvedValue([]);
    await expect(buildAdminProductCards(["p1"])).resolves.toBeNull();
  });
});
