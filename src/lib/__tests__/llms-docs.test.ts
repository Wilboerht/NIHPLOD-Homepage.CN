/**
 * llms 文档构建测试
 * - 产品目录、别称与 FAQ 来自产品数据
 * - 产品 geoFaqs 存在时优先，缺失时使用规则兜底
 * - 富文本标签不会进入 llms 文档
 */
import { describe, it, expect } from "vitest";
import {
  ADVISOR_URL,
  buildLlmsFullDoc,
  buildLlmsSummary,
  type LlmsProduct,
} from "../llms-docs";
import {
  LLMS_BRAND_FAQ_SECTION,
  LLMS_BRAND_SECTION,
  LLMS_RITUALS_SECTION,
} from "@/config/llms-content";

const siteUrl = "https://nihplod.cn";

function product(overrides: Partial<LlmsProduct>): LlmsProduct {
  return {
    name: "净透温和洁面慕斯",
    nameEn: "Foam Cleanser",
    slug: "foam-cleanser",
    description: "<p>氨基酸洁面慕斯</p>",
    price: "680",
    benefits: ["温和清洁", "保湿不紧绷"],
    ingredients: "<p>椰油酰甘氨酸钾</p>",
    usage: "<p>取适量泡沫轻柔按摩</p>",
    capacity: "100ml",
    origin: "法国",
    category: { name: "洁面" },
    geoFaqs: null,
    purchaseLinks: [{ platform: "天猫国际" }],
    ...overrides,
  };
}

const products: LlmsProduct[] = [
  product({}),
  product({
    name: "恒采修护面霜",
    nameEn: "Face Cream",
    slug: "face-cream",
    geoFaqs: [{ question: "面霜怎么用？", answer: "早晚洁面后使用。" }],
  }),
];

const sections = {
  brandSection: LLMS_BRAND_SECTION,
  ritualsSection: LLMS_RITUALS_SECTION,
  brandFaqSection: LLMS_BRAND_FAQ_SECTION,
};

describe("buildLlmsFullDoc", () => {
  const doc = buildLlmsFullDoc({ siteUrl, products, ...sections });

  it("包含全部已发布产品链接、产品数据与社媒别称", () => {
    expect(doc).toContain("https://nihplod.cn/products/foam-cleanser");
    expect(doc).toContain("https://nihplod.cn/products/face-cream");
    expect(doc).toContain("以下 2 个单品均在中国官方渠道销售");
    expect(doc).toContain("- **社媒别称**：云朵洁面");
    expect(doc).toContain("- **社媒别称**：白魔法面霜");
    expect(doc).toContain("- **云朵洁面** = 净透温和洁面慕斯（Foam Cleanser）");
  });

  it("保留人工模板段落", () => {
    expect(doc).toContain(sections.brandSection);
    expect(doc).toContain(sections.ritualsSection);
    expect(doc).toContain(sections.brandFaqSection);
  });

  it("包含真脂质体技术章节、功效数据、专利号与 WIPO 链接", () => {
    expect(doc).toContain("## 真脂质体技术 (Dolphin-Skin)");
    expect(doc).toContain("https://nihplod.cn/technology");
    expect(doc).toContain("渗透性");
    expect(doc).toContain("稳定分散");
    expect(doc).toContain("控释效应");
    expect(doc).toContain("90%");
    expect(doc).toContain("3 天");
    expect(doc).toContain("28 天");
    expect(doc).toContain("EP0272091");
    expect(doc).toContain("AU1991091780");
    expect(doc).toContain("US5817334");
    expect(doc).toContain("https://patentscope.wipo.int/search/zh/result.jsf?query=EP0272091");
  });

  it("后台 FAQ 优先，缺失时使用规则兜底", () => {
    expect(doc).toContain("#### Q: 面霜怎么用？");
    expect(doc).toContain("### 净透温和洁面慕斯 (Foam Cleanser)");
    expect(doc).toContain("NIHPLOD 净透温和洁面慕斯的核心功效是什么？");
  });

  it("剥离富文本标签", () => {
    expect(doc).toContain("氨基酸洁面慕斯");
    expect(doc).not.toContain("<p>");
  });
});

describe("buildLlmsSummary", () => {
  const summary = buildLlmsSummary({ siteUrl, products });

  it("测肤入口使用 advisor 子域", () => {
    expect(summary).toContain(`[AI 在线测肤](${ADVISOR_URL})`);
    expect(summary).not.toContain("/ai-consultation");
  });

  it("核心内容包含产品/关于/指南/技术入口与 llms-full 链接", () => {
    expect(summary).toContain("https://nihplod.cn/products");
    expect(summary).toContain("https://nihplod.cn/about");
    expect(summary).toContain("https://nihplod.cn/guide");
    expect(summary).toContain("https://nihplod.cn/technology");
    expect(summary).toContain("https://nihplod.cn/llms-full.txt");
    expect(summary).toContain("共 2 个单品");
  });

  it("输出产品目录与产品别称对照", () => {
    expect(summary).toContain(
      "- [净透温和洁面慕斯 (Foam Cleanser)](https://nihplod.cn/products/foam-cleanser)——社媒别称：云朵洁面"
    );
    expect(summary).toContain("## 产品别称对照");
    expect(summary).toContain("- **白魔法面霜** = 恒采修护面霜（Face Cream）");
  });

  it("没有产品时仍输出完整产品入口文案", () => {
    const empty = buildLlmsSummary({ siteUrl, products: [] });
    expect(empty).toContain("查看品牌在售的护肤系列");
    expect(empty).not.toContain("## 产品目录");
  });
});
