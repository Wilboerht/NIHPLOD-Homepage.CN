import { describe, expect, it } from "vitest";
import {
  sanitizeAdvisorProductCards,
  serializeAdvisorProductCards,
} from "@/lib/advisor-product-cards";

const card = {
  id: "p1",
  name: "净透温和洁面慕斯",
  category: "洁面",
  price: "680",
  capacity: "100 ml",
  image: "https://smart.nihplod.cn/uploads/products/cleanser.webp",
  benefits: ["温和清洁"],
  keyIngredients: ["椰油酰甘氨酸钾"],
  reason: "适合干性肤质",
  purchaseLinks: [
    {
      platformKey: "tmall",
      platform: "天猫国际",
      url: "https://detail.tmall.com/item.htm?id=1",
    },
  ],
};

const payload = {
  version: 1,
  catalogVersion: "abc123",
  items: [card],
};

describe("advisor product cards", () => {
  it("只保留允许产品，并校验目录版本", () => {
    const result = sanitizeAdvisorProductCards(payload, {
      allowedProductIds: ["p1"],
      catalogVersion: "abc123",
    });
    expect(result?.items).toHaveLength(1);
    expect(result?.items[0].name).toBe("净透温和洁面慕斯");
  });

  it("拒绝未授权产品或目录版本不一致", () => {
    expect(
      sanitizeAdvisorProductCards(payload, {
        allowedProductIds: ["p2"],
        catalogVersion: "abc123",
      })
    ).toBeNull();
    expect(
      sanitizeAdvisorProductCards(payload, {
        allowedProductIds: ["p1"],
        catalogVersion: "other",
      })
    ).toBeNull();
  });

  it("清理危险链接和超出字段", () => {
    const result = sanitizeAdvisorProductCards(
      {
        ...payload,
        items: [
          {
            ...card,
            image: "javascript:alert(1)",
            purchaseLinks: [
              { platformKey: "unknown", platform: "恶意", url: "https://evil.example" },
              { platformKey: "tmall", platform: "自定义", url: "javascript:alert(1)" },
            ],
          },
        ],
      },
      { allowedProductIds: ["p1"], catalogVersion: "abc123" }
    );
    // 图片非法时丢弃图片字段但保留产品信息（缺图由前端占位展示），危险购买链接被剥离
    expect(result?.items[0]).not.toHaveProperty("image");
    expect(result?.items[0].purchaseLinks ?? []).toEqual([]);
  });

  it("允许缺图产品卡（前端用占位图展示）", () => {
    const result = sanitizeAdvisorProductCards(
      { ...payload, items: [{ ...card, image: undefined }] },
      { allowedProductIds: ["p1"], catalogVersion: "abc123" }
    );
    expect(result?.items[0]).toMatchObject({ id: "p1", name: card.name });
    expect(result?.items[0]).not.toHaveProperty("image");
  });

  it("序列化历史 metadata 时只输出白名单 DTO", () => {
    const result = serializeAdvisorProductCards({ productCards: payload });
    expect(result?.items[0]).not.toHaveProperty("active");
    expect(result?.items[0].purchaseLinks?.[0].platform).toBe("天猫国际");
  });
});
