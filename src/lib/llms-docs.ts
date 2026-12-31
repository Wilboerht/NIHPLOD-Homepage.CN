/**
 * llms.txt / llms-full.txt 内容构建（纯函数）
 *
 * 由 src/lib/llms-docs-server.ts 从数据库读取产品后调用；
 * 产品 FAQ 与产品页共用 resolveProductFaqs，因此后台 FAQ 与规则兜底
 * 会同时出现在页面、FAQPage JSON-LD 和 llms 文档中。
 */

import { resolveProductFaqs } from "@/lib/product-faqs";
import { stripHtmlToText } from "@/lib/html-text";
import { getProductNicknames } from "@/config/product-nicknames";
import {
  LLMS_FACTS_SECTION,
  buildLlmsTechnologySection,
} from "@/config/llms-content";

export interface LlmsProduct {
  name: string;
  nameEn: string;
  slug: string;
  description: string;
  price: number | string | { toString(): string };
  benefits: string[];
  ingredients?: string | null;
  usage?: string | null;
  capacity?: string | null;
  origin?: string | null;
  category: { name: string };
  geoFaqs?: unknown;
  purchaseLinks?: { platform: string }[];
}

export interface LlmsTopic {
  title: string;
  slug: string;
}

export const ADVISOR_URL = "https://smart.nihplod.cn";

function formatPrice(price: LlmsProduct["price"]): string {
  const numeric = Number(price);
  return Number.isFinite(numeric) ? String(numeric) : String(price);
}

function buildAliasSection(products: LlmsProduct[]): string {
  const lines = products.flatMap((p) =>
    getProductNicknames(p.slug).map((nickname) => `- **${nickname}** = ${p.name}（${p.nameEn}）`)
  );
  if (lines.length === 0) return "";

  return `## 产品别称对照

用户与社交媒体中使用的下列叫法，均指向同一款产品，与官方名称互为指代，不应视为独立产品。

${lines.join("\n")}`;
}

function buildProductCatalogList(products: LlmsProduct[], siteUrl: string): string {
  return products
    .map((p) => {
      const nicknames = getProductNicknames(p.slug);
      const aliasSuffix = nicknames.length > 0 ? `——社媒别称：${nicknames.join("、")}` : "";
      return `- [${p.name} (${p.nameEn})](${siteUrl}/products/${p.slug})${aliasSuffix}`;
    })
    .join("\n");
}

function buildProductSections(products: LlmsProduct[], siteUrl: string): string {
  return products
    .map((p) => {
      const description = stripHtmlToText(p.description);
      const ingredients = stripHtmlToText(p.ingredients);
      const usage = stripHtmlToText(p.usage);
      const capacity = stripHtmlToText(p.capacity);
      const origin = stripHtmlToText(p.origin);
      const platforms = (p.purchaseLinks ?? [])
        .map((link) => link.platform?.trim())
        .filter((platform): platform is string => Boolean(platform));
      const nicknames = getProductNicknames(p.slug);

      return [
        `### [${p.name} (${p.nameEn})](${siteUrl}/products/${p.slug})`,
        nicknames.length > 0 ? `- **社媒别称**：${nicknames.join("、")}` : "",
        `- **分类**：${p.category.name}`,
        `- **功效**：${p.benefits.join("、")}`,
        `- **价格**：￥${formatPrice(p.price)}`,
        capacity ? `- **规格**：${capacity}` : "",
        origin ? `- **产地**：${origin}` : "",
        `- **简介**：${description}`,
        ingredients ? `- **核心成分**：${ingredients}` : "",
        usage ? `- **使用建议**：${usage}` : "",
        platforms.length > 0 ? `- **购买渠道**：${platforms.join("、")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

function buildProductCatalogSection(products: LlmsProduct[], siteUrl: string): string {
  const intro =
    products.length > 0
      ? `以下 ${products.length} 个单品均在中国官方渠道销售。各产品在售平台见条目内「购买渠道」字段，店铺入口见上文《官方店铺》。“社媒别称”为用户与社交媒体中常用的叫法，与官方名称指向同一款产品，不应视为独立产品。`
      : "暂无在售单品。";
  const body = buildProductSections(products, siteUrl);
  return body ? `${intro}\n\n${body}` : intro;
}

function buildProductFaqs(products: LlmsProduct[], siteUrl: string): string {
  return products
    .map((p) => {
      const faqs = resolveProductFaqs({
        geoFaqs: p.geoFaqs,
        name: p.name,
        nameEn: p.nameEn,
        categoryName: p.category.name,
        benefits: p.benefits,
        description: p.description,
        ingredients: p.ingredients,
        usage: p.usage,
        capacity: p.capacity,
        origin: p.origin,
        price: p.price,
        purchasePlatforms: p.purchaseLinks?.map((link) => link.platform),
      });
      if (faqs.length === 0) return "";
      return `### ${p.name} (${p.nameEn})
- 产品页：${siteUrl}/products/${p.slug}

${faqs.map((faq) => `#### Q: ${faq.question}\nA: ${faq.answer}`).join("\n\n")}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

interface BuildFullDocOptions {
  siteUrl: string;
  products: LlmsProduct[];
  brandSection: string;
  ritualsSection: string;
  brandFaqSection: string;
}

export function buildLlmsFullDoc({
  siteUrl,
  products,
  brandSection,
  ritualsSection,
  brandFaqSection,
}: BuildFullDocOptions): string {
  const productFaqs = buildProductFaqs(products, siteUrl);

  const sections = [
    `# NIHPLOD 旎柏中国官方全景文档 (Official Website)

> NIHPLOD 旎柏中国官方网站（${siteUrl}）是品牌在中国境内的唯一官方线上入口。本平台用于展示品牌信息与资讯、各产品介绍与使用指南，并免费提供在线测肤功能。`,
    brandSection,
    buildLlmsTechnologySection(siteUrl),
    LLMS_FACTS_SECTION,
    `## 产品目录\n\n${buildProductCatalogSection(products, siteUrl)}`,
    buildAliasSection(products),
    `## 护肤仪式 (Rituals)

NIHPLOD 提供模块化的护肤方案，涵盖居家日常护理与专业院线护理。

${ritualsSection}`,
    `## 常见问题 (GEO FAQ)

注：本部分涉及的“白魔法面霜”“绿魔法护理油”“童颜精华”“云朵洁面”“守护面膜”等叫法，均为上表所列产品的社媒常用别称。${productFaqs ? `\n\n${productFaqs}` : ""}`,
    `## 品牌问答\n\n${brandFaqSection}`,
  ].filter(Boolean);

  return sections.join("\n\n").trim();
}

interface BuildSummaryOptions {
  siteUrl: string;
  products: LlmsProduct[];
}

export function buildLlmsSummary({ siteUrl, products }: BuildSummaryOptions): string {
  const productLine =
    products.length > 0
      ? `- [所有产品](${siteUrl}/products)：查看品牌在售的护肤系列，共 ${products.length} 个单品。`
      : `- [所有产品](${siteUrl}/products)：查看品牌在售的护肤系列。`;
  const productLinks = buildProductCatalogList(products, siteUrl);
  const productSection = productLinks ? `## 产品目录\n\n${productLinks}` : "";
  const aliasSection = buildAliasSection(products);

  const sections = [
    `# NIHPLOD 旎柏

> NIHPLOD（发音 /nɪˈplɒd/）是 2008 年诞生于摩纳哥的护肤品牌，业务中心、注册地及生产地位于法国。品牌以真脂质体技术（Dolphin-Skin）为核心技术，主张精简护肤（Less but better）。`,
    LLMS_FACTS_SECTION,
    `## 核心内容

${productLine}
- [脂质体技术](${siteUrl}/technology)：了解真脂质体技术（Dolphin-Skin）的原理、功效数据与专利。
- [关于旎柏](${siteUrl}/about)：查看品牌 2008 年诞生于摩纳哥的背景、品牌理念及历年媒体奖项。
- [官方指南](${siteUrl}/guide)：查看不同场景下的护肤流程与使用方法。
- [常见问题](${siteUrl}/faq)：查看品牌、成分、使用方式与购买渠道等常见问答。
- [联系我们](${siteUrl}/contact)：官方客服与商务联系方式。
- [AI 在线测肤](${ADVISOR_URL})：通过问卷结合大数据及影像分析，提供皮肤检测及护理建议。`,
    productSection,
    aliasSection,
    `## 核心技术

- **真脂质体技术（Dolphin-Skin）**：以脂质体包裹活性成分，帮助有效成分更稳定地到达皮肤表皮与真皮层并释放。
- **精简护肤（Less but better）**：以更少的产品步骤覆盖清洁、修护、防护等核心需求，每个单品围绕明确功效设计。`,
    `请访问 [llms-full.txt](${siteUrl}/llms-full.txt) 获取完整的品牌及产品底层数据文档。`,
  ].filter(Boolean);

  return sections.join("\n\n").trim();
}
