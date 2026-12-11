import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const ARTICLE_REVISION_LIMIT = 50;

export interface ArticleRevisionSnapshot {
  title: string;
  slug: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  coverImageAlt: string | null;
  tags: string[];
  authorName: string | null;
  featured: boolean;
  order: number;
  seoTitle: string | null;
  seoDescription: string | null;
  published: boolean;
  publishedAt: string | null;
  publishedNotifiedAt: string | null;
  collectionIds: string[];
  relatedProductIds: string[];
}

export const articleRevisionSnapshotSchema = z.object({
  title: z.string().min(1),
  slug: z.string(),
  excerpt: z.string().nullable(),
  content: z.string(),
  coverImage: z.string().nullable(),
  coverImageAlt: z.string().nullable(),
  tags: z.array(z.string()),
  authorName: z.string().nullable(),
  featured: z.boolean(),
  order: z.number().int(),
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
  published: z.boolean(),
  publishedAt: z.string().nullable(),
  publishedNotifiedAt: z.string().nullable(),
  collectionIds: z.array(z.string()),
  relatedProductIds: z.array(z.string()),
});

export interface RevisionSourceArticle {
  title: string;
  slug: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  coverImageAlt: string | null;
  tags: string[];
  authorName: string | null;
  featured: boolean;
  order: number;
  seoTitle: string | null;
  seoDescription: string | null;
  published: boolean;
  publishedAt: Date | null;
  publishedNotifiedAt: Date | null;
  collections: { collectionId: string }[];
  relatedProducts: { productId: string }[];
}

export function buildArticleRevisionSnapshot(
  article: RevisionSourceArticle
): ArticleRevisionSnapshot {
  return {
    title: article.title,
    slug: article.slug,
    excerpt: article.excerpt,
    content: article.content,
    coverImage: article.coverImage,
    coverImageAlt: article.coverImageAlt,
    tags: article.tags,
    authorName: article.authorName,
    featured: article.featured,
    order: article.order,
    seoTitle: article.seoTitle,
    seoDescription: article.seoDescription,
    published: article.published,
    publishedAt: article.publishedAt?.toISOString() ?? null,
    publishedNotifiedAt: article.publishedNotifiedAt?.toISOString() ?? null,
    collectionIds: article.collections.map((entry) => entry.collectionId),
    relatedProductIds: article.relatedProducts.map((entry) => entry.productId),
  };
}

export async function createArticleRevision(
  tx: Prisma.TransactionClient,
  input: {
    articleId: string;
    editorId?: string | null;
    editorName?: string | null;
    reason: "create" | "update" | "delete" | "restore";
    snapshot: ArticleRevisionSnapshot;
  }
): Promise<void> {
  await tx.articleRevision.create({
    data: {
      articleId: input.articleId,
      editorId: input.editorId ?? null,
      editorName: input.editorName ?? null,
      reason: input.reason,
      title: input.snapshot.title,
      slug: input.snapshot.slug,
      published: input.snapshot.published,
      publishedAt: input.snapshot.publishedAt ? new Date(input.snapshot.publishedAt) : null,
      snapshot: input.snapshot as unknown as Prisma.InputJsonValue,
    },
  });

  const stale = await tx.articleRevision.findMany({
    where: { articleId: input.articleId },
    orderBy: { createdAt: "desc" },
    skip: ARTICLE_REVISION_LIMIT,
    select: { id: true },
  });
  if (stale.length > 0) {
    await tx.articleRevision.deleteMany({
      where: { id: { in: stale.map((revision) => revision.id) } },
    });
  }
}

/** 读取文章并生成版本快照所需的关系数据 */
export async function loadArticleForRevision(articleId: string) {
  return prisma.article.findUnique({
    where: { id: articleId },
    select: {
      id: true,
      title: true,
      slug: true,
      excerpt: true,
      content: true,
      coverImage: true,
      coverImageAlt: true,
      tags: true,
      authorName: true,
      featured: true,
      order: true,
      seoTitle: true,
      seoDescription: true,
      published: true,
      publishedAt: true,
      publishedNotifiedAt: true,
      deletedAt: true,
      collections: { select: { collectionId: true } },
      relatedProducts: { select: { productId: true } },
    },
  });
}
