import { describe, it, expect } from "vitest";
import { CreateArticleSchema, UpdateArticleSchema } from "../article";

const TOPIC_ID = "a".repeat(24);
const PRODUCT_ID = "b".repeat(24);

const baseArticle = {
  title: "脂质体是什么",
  slug: "what-is-liposome",
  content: "<p>正文内容</p>",
  collectionIds: [TOPIC_ID],
  published: true,
};

describe("CreateArticleSchema", () => {
  it("接受合法文章并应用默认值", () => {
    const parsed = CreateArticleSchema.parse(baseArticle);
    expect(parsed.slug).toBe("what-is-liposome");
    expect(parsed.tags).toEqual([]);
    expect(parsed.relatedProductIds).toEqual([]);
    expect(parsed.featured).toBe(false);
  });

  it("slug 自动转小写并拒绝保留字", () => {
    const parsed = CreateArticleSchema.parse({ ...baseArticle, slug: "What-Is-Liposome" });
    expect(parsed.slug).toBe("what-is-liposome");

    for (const slug of ["topics", "feed.xml", "new", "edit"]) {
      expect(CreateArticleSchema.safeParse({ ...baseArticle, slug }).success).toBe(false);
    }
  });

  it("拒绝非法 slug 字符", () => {
    for (const slug of ["含中文", "has space", "UPPER_CASE", "-leading", "trailing-"]) {
      expect(CreateArticleSchema.safeParse({ ...baseArticle, slug }).success).toBe(false);
    }
  });

  it("发布时必须有正文和至少一个专题", () => {
    expect(
      CreateArticleSchema.safeParse({ ...baseArticle, content: "", published: true }).success
    ).toBe(false);
    expect(
      CreateArticleSchema.safeParse({ ...baseArticle, collectionIds: [], published: true }).success
    ).toBe(false);

    // 草稿允许为空正文、无专题
    expect(
      CreateArticleSchema.safeParse({
        ...baseArticle,
        content: "",
        collectionIds: [],
        published: false,
      }).success
    ).toBe(true);
  });

  it("标签去重并拒绝超量", () => {
    const parsed = CreateArticleSchema.parse({
      ...baseArticle,
      tags: ["成分", "成分", " 屏障修护 "],
    });
    expect(parsed.tags).toEqual(["成分", "屏障修护"]);

    expect(
      CreateArticleSchema.safeParse({
        ...baseArticle,
        tags: Array.from({ length: 11 }, (_, index) => `标签${index}`),
      }).success
    ).toBe(false);
  });

  it("关联产品接受 CUID 并限制数量", () => {
    expect(
      CreateArticleSchema.safeParse({ ...baseArticle, relatedProductIds: [PRODUCT_ID] }).success
    ).toBe(true);
    expect(
      CreateArticleSchema.safeParse({ ...baseArticle, relatedProductIds: ["not-a-cuid"] }).success
    ).toBe(false);
  });
});

describe("UpdateArticleSchema", () => {
  it("允许只更新部分字段", () => {
    const parsed = UpdateArticleSchema.parse({ published: false });
    expect(parsed).toEqual({ published: false });
  });

  it("拒绝非法 slug 与超长 SEO 标题", () => {
    expect(UpdateArticleSchema.safeParse({ slug: "topics" }).success).toBe(false);
    expect(UpdateArticleSchema.safeParse({ seoTitle: "长".repeat(81) }).success).toBe(false);
  });
});
