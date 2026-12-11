/**
 * 品牌动态专题（专题合集）验证 Schema
 */
import { z } from "zod";
import { cuidSchema } from "@/lib/validation";
import {
  ARTICLE_SLUG_REGEX,
  ARTICLE_SLUG_MAX_LENGTH,
  JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION,
} from "@/config/journal";

export const collectionSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "URL 别名至少 2 个字符")
  .max(ARTICLE_SLUG_MAX_LENGTH, `URL 别名不能超过 ${ARTICLE_SLUG_MAX_LENGTH} 个字符`)
  .regex(ARTICLE_SLUG_REGEX, "URL 别名只能包含小写字母、数字和连字符");

const coverImageSchema = z
  .string()
  .trim()
  .max(2000)
  .optional()
  .nullable()
  .transform((value) => (value ? value : null));

const collectionFields = {
  title: z.string().trim().min(1, "请输入专题名称").max(50, "专题名称不能超过 50 个字符"),
  slug: collectionSlugSchema,
  subtitle: z
    .string()
    .trim()
    .max(100, "副标题不能超过 100 个字符")
    .optional()
    .nullable()
    .transform((value) => (value ? value : null)),
  description: z
    .string()
    .trim()
    .max(2000, "导语不能超过 2000 个字符")
    .optional()
    .nullable()
    .transform((value) => (value ? value : null)),
  coverImage: coverImageSchema,
  coverImageAlt: z
    .string()
    .trim()
    .max(200, "封面图描述不能超过 200 个字符")
    .optional()
    .nullable()
    .transform((value) => (value ? value : null)),
  featured: z.boolean().default(false),
  indexable: z.boolean().default(false),
  order: z.number().int().min(0).optional(),
};

export function validateCollectionPublishRules(
  data: {
    featured: boolean;
    indexable: boolean;
    description: string | null;
    coverImage: string | null;
  },
  ctx: z.RefinementCtx
): void {
  if (data.indexable && (data.description?.length ?? 0) < JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION) {
    ctx.addIssue({
      code: "custom",
      message: `开启索引前请填写至少 ${JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION} 字的专题导语`,
      path: ["description"],
    });
  }
  if (data.featured && !data.coverImage) {
    ctx.addIssue({
      code: "custom",
      message: "首页精选专题需要上传封面图",
      path: ["coverImage"],
    });
  }
}

export const CreateCollectionSchema = z.object(collectionFields).superRefine((data, ctx) => {
  validateCollectionPublishRules(data, ctx);
});

export const UpdateCollectionSchema = z.object({
  title: collectionFields.title.optional(),
  // slug 创建后不可修改，避免专题 URL 失效（在 API 中拒绝 slug 变更）
  slug: collectionSlugSchema.optional(),
  subtitle: collectionFields.subtitle.optional(),
  description: collectionFields.description.optional(),
  coverImage: coverImageSchema.optional(),
  coverImageAlt: collectionFields.coverImageAlt.optional(),
  featured: z.boolean().optional(),
  indexable: z.boolean().optional(),
  order: z.number().int().min(0).optional(),
  articleIds: z.array(cuidSchema).max(100, "单个专题最多 100 篇文章").optional(),
  /** 乐观并发：客户端读取到的 updatedAt，服务端不一致时返回 409 */
  expectedUpdatedAt: z.string().trim().optional(),
});
