/**
 * 品牌动态专题与文章关系工具。
 *
 * - 索引资格判定（专题页 metadata / sitemap / 搜索引擎推送共用）
 * - 文章 ↔ 专题、文章 ↔ 相关产品 的关系同步
 * - 内容变更后的缓存失效
 */
import { revalidatePath, revalidateTag } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import {
  JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES,
  JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION,
} from "@/config/journal";
import { JOURNAL_TAG, LLMS_DOCS_TAG } from "@/lib/cache-tags";

/** 专题页是否满足被搜索引擎索引的条件（与是否在 sitemap / 可推送保持一致） */
export function canCollectionBeIndexed(
  collection: { indexable: boolean; description?: string | null },
  publishedArticleCount: number
): boolean {
  return (
    collection.indexable &&
    (collection.description?.trim().length ?? 0) >= JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION &&
    publishedArticleCount >= JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES
  );
}

/** 同步文章所属专题（删除不在列表中的关系，新增缺失关系） */
export async function syncArticleCollections(
  tx: Prisma.TransactionClient,
  articleId: string,
  collectionIds: string[]
): Promise<void> {
  const previous = await tx.articleCollectionItem.findMany({
    where: { articleId },
    select: { collectionId: true },
  });

  if (collectionIds.length === 0) {
    await tx.articleCollectionItem.deleteMany({ where: { articleId } });
    if (previous.length > 0) {
      await tx.articleCollection.updateMany({
        where: { id: { in: previous.map((item) => item.collectionId) } },
        data: { updatedAt: new Date() },
      });
    }
    return;
  }

  await tx.articleCollectionItem.deleteMany({
    where: { articleId, collectionId: { notIn: collectionIds } },
  });

  // 新增专题时追加到末尾，避免默认 order=0 插到专题最前
  const existingItems = await tx.articleCollectionItem.findMany({
    where: { collectionId: { in: collectionIds } },
    select: { collectionId: true, order: true },
  });
  const maxOrderByCollection = new Map<string, number>();
  for (const item of existingItems) {
    maxOrderByCollection.set(
      item.collectionId,
      Math.max(maxOrderByCollection.get(item.collectionId) ?? -1, item.order)
    );
  }

  await tx.articleCollectionItem.createMany({
    data: collectionIds.map((collectionId) => ({
      articleId,
      collectionId,
      order: (maxOrderByCollection.get(collectionId) ?? -1) + 1,
    })),
    skipDuplicates: true,
  });

  // 关系变更不会触碰父行，这里显式更新时间，供 sitemap lastmod/后台列表使用
  const affectedIds = Array.from(
    new Set([...previous.map((item) => item.collectionId), ...collectionIds])
  );
  await tx.articleCollection.updateMany({
    where: { id: { in: affectedIds } },
    data: { updatedAt: new Date() },
  });
}

/** 同步文章关联产品 */
export async function syncArticleProducts(
  tx: Prisma.TransactionClient,
  articleId: string,
  productIds: string[]
): Promise<void> {
  if (productIds.length === 0) {
    await tx.articleProduct.deleteMany({ where: { articleId } });
    return;
  }

  await tx.articleProduct.deleteMany({
    where: { articleId, productId: { notIn: productIds } },
  });
  await tx.articleProduct.createMany({
    data: productIds.map((productId, index) => ({ articleId, productId, order: index })),
    skipDuplicates: true,
  });
}

/**
 * 内容变更后的缓存失效。
 * 调用方负责决定是否推送搜索引擎（只有公开可见的 URL 才推送）。
 */
export function invalidateJournalCache(options: {
  articleSlugs?: string[];
  topicSlugs?: string[];
}): void {
  revalidateTag(JOURNAL_TAG, { expire: 0 });
  revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
  revalidatePath("/journal");
  revalidatePath("/sitemap.xml");

  for (const slug of new Set(options.articleSlugs ?? [])) {
    if (slug) revalidatePath(`/journal/${slug}`);
  }
  for (const slug of new Set(options.topicSlugs ?? [])) {
    if (slug) revalidatePath(`/journal/topics/${slug}`);
  }
}
