import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { invalidateJournalCache } from "@/lib/article-collections";
import {
  buildArticleRevisionSnapshot,
  createArticleRevision,
  loadArticleForRevision,
} from "@/lib/article-revisions";
import { enqueueUnusedAssetsAfterArticleDelete } from "@/lib/article-media-assets";

export interface ArticleMutationContext {
  editorId?: string | null;
  editorName?: string | null;
}

export interface ArticleDeletionResult {
  id: string;
  slug: string;
  title: string;
  topicSlugs: string[];
}

export interface ArticleDeletionTransactionOptions {
  /** 与删除操作同一事务内执行（用于强审计等原子操作） */
  inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
}

/** 移入回收站：保留文章数据与媒体引用，停止公开展示并记录版本快照 */
export async function softDeleteArticle(
  id: string,
  context: ArticleMutationContext,
  options?: ArticleDeletionTransactionOptions
): Promise<ArticleDeletionResult | null> {
  const existing = await prisma.article.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      title: true,
      deletedAt: true,
      collections: { select: { collectionId: true, collection: { select: { slug: true } } } },
    },
  });
  if (!existing) return null;
  if (existing.deletedAt) {
    // 幂等重复移入回收站也要留审计，记录本次调用原因
    if (options?.inTransaction) {
      await prisma.$transaction((tx) => options.inTransaction!(tx));
    }
    return {
      id: existing.id,
      slug: existing.slug,
      title: existing.title,
      topicSlugs: existing.collections.map((entry) => entry.collection.slug),
    };
  }

  const revisionSource = await loadArticleForRevision(id);
  if (!revisionSource) return null;

  const topicSlugs = existing.collections.map((entry) => entry.collection.slug);
  await prisma.$transaction(async (tx) => {
    await createArticleRevision(tx, {
      articleId: id,
      editorId: context.editorId ?? null,
      editorName: context.editorName ?? null,
      reason: "delete",
      snapshot: buildArticleRevisionSnapshot(revisionSource),
    });
    await tx.article.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        published: false,
        publishedAt: null,
        publishedNotifiedAt: null,
      },
    });
    if (existing.collections.length > 0) {
      await tx.articleCollection.updateMany({
        where: { id: { in: existing.collections.map((entry) => entry.collectionId) } },
        data: { updatedAt: new Date() },
      });
    }
    await options?.inTransaction?.(tx);
  });

  invalidateJournalCache({ articleSlugs: [existing.slug], topicSlugs });
  return { id: existing.id, slug: existing.slug, title: existing.title, topicSlugs };
}

/** 从回收站恢复：以草稿状态回到内容列表 */
export async function restoreArticleFromRecycleBin(
  id: string
): Promise<ArticleDeletionResult | null> {
  const existing = await prisma.article.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      title: true,
      deletedAt: true,
      collections: { select: { collection: { select: { slug: true } } } },
    },
  });
  if (!existing) return null;
  if (!existing.deletedAt) {
    return {
      id: existing.id,
      slug: existing.slug,
      title: existing.title,
      topicSlugs: existing.collections.map((entry) => entry.collection.slug),
    };
  }

  await prisma.article.update({
    where: { id },
    data: { deletedAt: null, published: false, publishedAt: null, publishedNotifiedAt: null },
  });
  const topicSlugs = existing.collections.map((entry) => entry.collection.slug);
  invalidateJournalCache({ articleSlugs: [existing.slug], topicSlugs });
  return { id: existing.id, slug: existing.slug, title: existing.title, topicSlugs };
}

/** 彻底删除：清理引用、删除文件任务，并失效前台缓存 */
export async function purgeArticle(
  id: string,
  options?: ArticleDeletionTransactionOptions
): Promise<ArticleDeletionResult | null> {
  const existing = await prisma.article.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      title: true,
      deletedAt: true,
      collections: {
        select: { collectionId: true, collection: { select: { slug: true } } },
      },
      mediaUsages: { select: { assetId: true } },
    },
  });
  // 只允许彻底删除回收站中的文章，避免与“恢复”操作竞态时误删正常文章
  if (!existing || !existing.deletedAt) return null;

  const topicSlugs = existing.collections.map((entry) => entry.collection.slug);
  await prisma.$transaction(async (tx) => {
    await tx.article.delete({ where: { id } });
    if (existing.collections.length > 0) {
      await tx.articleCollection.updateMany({
        where: { id: { in: existing.collections.map((entry) => entry.collectionId) } },
        data: { updatedAt: new Date() },
      });
    }
    await enqueueUnusedAssetsAfterArticleDelete(
      tx,
      existing.mediaUsages.map((usage) => usage.assetId)
    );
    await options?.inTransaction?.(tx);
  });

  invalidateJournalCache({ articleSlugs: [existing.slug], topicSlugs });
  return { id: existing.id, slug: existing.slug, title: existing.title, topicSlugs };
}

export async function purgeExpiredArticleRecycleBin(
  retentionDays: number,
  limit = 20
): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const rows = await prisma.article.findMany({
    where: { deletedAt: { lt: cutoff } },
    orderBy: { deletedAt: "asc" },
    take: limit,
    select: { id: true },
  });
  let purged = 0;
  for (const row of rows) {
    const result = await purgeArticle(row.id);
    if (result) purged += 1;
  }
  return purged;
}

/** 供事务内使用：写入一条文章版本快照（例如恢复前） */
export async function createRevisionForArticle(
  tx: Prisma.TransactionClient,
  articleId: string,
  context: ArticleMutationContext,
  reason: "create" | "update" | "delete" | "restore"
): Promise<void> {
  const source = await tx.article.findUnique({
    where: { id: articleId },
    select: {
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
      collections: { select: { collectionId: true } },
      relatedProducts: { select: { productId: true } },
    },
  });
  if (!source) return;
  await createArticleRevision(tx, {
    articleId,
    editorId: context.editorId ?? null,
    editorName: context.editorName ?? null,
    reason,
    snapshot: buildArticleRevisionSnapshot(source),
  });
}
