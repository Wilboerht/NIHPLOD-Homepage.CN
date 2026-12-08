/**
 * 品牌动态文章验证 Schema
 */
import { z } from "zod";
import { cuidSchema } from "@/lib/validation";
import {
  ARTICLE_CONTENT_MAX_LENGTH,
  ARTICLE_EXCERPT_MAX_LENGTH,
  ARTICLE_RELATED_PRODUCTS_MAX_COUNT,
  ARTICLE_SEO_DESCRIPTION_MAX_LENGTH,
  ARTICLE_SEO_TITLE_MAX_LENGTH,
  ARTICLE_SLUG_MAX_LENGTH,
  ARTICLE_SLUG_REGEX,
  ARTICLE_SLUG_RESERVED,
  ARTICLE_TAG_MAX_LENGTH,
  ARTICLE_TAGS_MAX_COUNT,
  ARTICLE_TITLE_MAX_LENGTH,
} from "@/config/journal";

export const articleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "URL 别名至少 2 个字符")
  .max(ARTICLE_SLUG_MAX_LENGTH, `URL 别名不能超过 ${ARTICLE_SLUG_MAX_LENGTH} 个字符`)
  .regex(ARTICLE_SLUG_REGEX, "URL 别名只能包含小写字母、数字和连字符")
  .refine(
    (value) => !(ARTICLE_SLUG_RESERVED as readonly string[]).includes(value),
    "该 URL 别名为系统保留字"
  );

const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .optional()
    .nullable()
    .transform((value) => (value ? value : null));

const coverImageSchema = z
  .string()
  .trim()
  .max(2000)
  .optional()
  .nullable()
  .transform((value) => (value ? value : null));

const tagsSchema = z
  .array(z.string().trim().min(1).max(ARTICLE_TAG_MAX_LENGTH))
  .max(ARTICLE_TAGS_MAX_COUNT, `标签最多 ${ARTICLE_TAGS_MAX_COUNT} 个`)
  .transform((tags) => Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean))))
  .default([]);

const articleFields = {
  title: z
    .string()
    .trim()
    .min(1, "请输入标题")
    .max(ARTICLE_TITLE_MAX_LENGTH, `标题不能超过 ${ARTICLE_TITLE_MAX_LENGTH} 个字符`),
  slug: articleSlugSchema,
  excerpt: optionalText(ARTICLE_EXCERPT_MAX_LENGTH, "摘要不能超过 500 个字符"),
  content: z.string().max(ARTICLE_CONTENT_MAX_LENGTH, "正文内容过长").default(""),
  coverImage: coverImageSchema,
  coverImageAlt: optionalText(200, "封面图描述不能超过 200 个字符"),
  tags: tagsSchema,
  authorName: optionalText(50, "作者名称不能超过 50 个字符"),
  featured: z.boolean().default(false),
  order: z.number().int().min(0).optional(),
  seoTitle: optionalText(
    ARTICLE_SEO_TITLE_MAX_LENGTH,
    `SEO 标题不能超过 ${ARTICLE_SEO_TITLE_MAX_LENGTH} 个字符`
  ),
  seoDescription: optionalText(
    ARTICLE_SEO_DESCRIPTION_MAX_LENGTH,
    `SEO 描述不能超过 ${ARTICLE_SEO_DESCRIPTION_MAX_LENGTH} 个字符`
  ),
};

function hasMeaningfulContent(html: string): boolean {
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .trim();
  if (text) return true;
  return /<img\b/i.test(html);
}

export const CreateArticleSchema = z
  .object({
    ...articleFields,
    published: z.boolean().default(false),
    collectionIds: z.array(cuidSchema).max(10, "专题最多选择 10 个").default([]),
    relatedProductIds: z
      .array(cuidSchema)
      .max(ARTICLE_RELATED_PRODUCTS_MAX_COUNT, "关联产品数量过多")
      .default([]),
  })
  .superRefine((data, ctx) => {
    if (data.published && !hasMeaningfulContent(data.content)) {
      ctx.addIssue({ code: "custom", message: "发布前请填写正文内容", path: ["content"] });
    }
    if (data.published && data.collectionIds.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "发布前请至少选择一个专题",
        path: ["collectionIds"],
      });
    }
  });

export const UpdateArticleSchema = z.object({
  title: articleFields.title.optional(),
  slug: articleSlugSchema.optional(),
  excerpt: optionalText(ARTICLE_EXCERPT_MAX_LENGTH, "摘要不能超过 500 个字符").optional(),
  content: z.string().max(ARTICLE_CONTENT_MAX_LENGTH, "正文内容过长").optional(),
  coverImage: coverImageSchema.optional(),
  coverImageAlt: optionalText(200, "封面图描述不能超过 200 个字符").optional(),
  tags: z
    .array(z.string().trim().min(1).max(ARTICLE_TAG_MAX_LENGTH))
    .max(ARTICLE_TAGS_MAX_COUNT, `标签最多 ${ARTICLE_TAGS_MAX_COUNT} 个`)
    .transform((tags) => Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean))))
    .optional(),
  authorName: optionalText(50, "作者名称不能超过 50 个字符").optional(),
  featured: z.boolean().optional(),
  order: z.number().int().min(0).optional(),
  seoTitle: optionalText(
    ARTICLE_SEO_TITLE_MAX_LENGTH,
    `SEO 标题不能超过 ${ARTICLE_SEO_TITLE_MAX_LENGTH} 个字符`
  ).optional(),
  seoDescription: optionalText(
    ARTICLE_SEO_DESCRIPTION_MAX_LENGTH,
    `SEO 描述不能超过 ${ARTICLE_SEO_DESCRIPTION_MAX_LENGTH} 个字符`
  ).optional(),
  published: z.boolean().optional(),
  collectionIds: z.array(cuidSchema).max(10, "专题最多选择 10 个").optional(),
  relatedProductIds: z
    .array(cuidSchema)
    .max(ARTICLE_RELATED_PRODUCTS_MAX_COUNT, "关联产品数量过多")
    .optional(),
});

export { hasMeaningfulContent };
