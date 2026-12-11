import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { findInvalidArticleImageUrl } from "@/lib/article-media";
import { collectArticleImageRefs, syncArticleMediaUsage } from "@/lib/article-media-assets";
import {
  articleRevisionSnapshotSchema,
  buildArticleRevisionSnapshot,
  createArticleRevision,
} from "@/lib/article-revisions";
import {
  invalidateJournalCache,
  syncArticleCollections,
  syncArticleProducts,
} from "@/lib/article-collections";
import { getQualifiedTopicSlugsForArticle } from "@/lib/articles";
import { hasMeaningfulContent } from "@/schemas/article";
import { journalArticlePath, journalTopicPath } from "@/config/journal";
import { pushSearchEngines } from "@/lib/search-push";

export class ArticleRestoreError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ArticleRestoreError";
  }
}

export interface RestoreRevisionResult {
  slug: string;
  title: string;
  visibleNow: boolean;
}

export async function restoreArticleRevision(input: {
  articleId: string;
  revisionId: string;
  editorId?: string | null;
  editorName?: string | null;
}): Promise<RestoreRevisionResult> {
  const article = await prisma.article.findUnique({
    where: { id: input.articleId },
    select: {
      id: true,
      slug: true,
      title: true,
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
      updatedAt: true,
      collections: {
        select: { collectionId: true, collection: { select: { slug: true } } },
      },
      relatedProducts: { select: { productId: true } },
    },
  });
  if (!article) throw new ArticleRestoreError("NOT_FOUND", 404, "文章不存在");
  if (article.deletedAt) {
    throw new ArticleRestoreError(
      "ARTICLE_IN_RECYCLE_BIN",
      409,
      "文章在回收站中，请先恢复后再使用版本历史"
    );
  }

  const revision = await prisma.articleRevision.findFirst({
    where: { id: input.revisionId, articleId: input.articleId },
    select: { id: true, snapshot: true },
  });
  if (!revision) throw new ArticleRestoreError("NOT_FOUND", 404, "版本记录不存在");
  const parsed = articleRevisionSnapshotSchema.safeParse(revision.snapshot);
  if (!parsed.success) {
    throw new ArticleRestoreError("INVALID_REVISION", 400, "版本快照已损坏，无法恢复");
  }
  const snapshot = parsed.data;

  const content = sanitizeArticleHtml(snapshot.content);
  const invalidImage = findInvalidArticleImageUrl({
    coverImage: snapshot.coverImage,
    content,
  });
  if (invalidImage) {
    throw new ArticleRestoreError(
      "INVALID_IMAGE_URL",
      400,
      "该版本包含不合法的图片地址，请先修复后再恢复"
    );
  }

  const nextPublished = snapshot.published;
  const parsedPublishedAt = snapshot.publishedAt ? new Date(snapshot.publishedAt) : null;
  if (parsedPublishedAt && Number.isNaN(parsedPublishedAt.getTime())) {
    throw new ArticleRestoreError("INVALID_REVISION", 400, "版本中的发布时间无效");
  }
  const nextPublishedAt = nextPublished ? (parsedPublishedAt ?? new Date()) : null;
  if (nextPublished && !hasMeaningfulContent(content)) {
    throw new ArticleRestoreError("VALIDATION_ERROR", 400, "该版本正文为空，无法恢复为发布状态");
  }

  const collectionIds = Array.from(new Set(snapshot.collectionIds));
  const collections =
    collectionIds.length > 0
      ? await prisma.articleCollection.findMany({
          where: { id: { in: collectionIds } },
          select: { id: true, slug: true },
        })
      : [];
  if (nextPublished && collections.length === 0) {
    throw new ArticleRestoreError("INVALID_TOPIC", 400, "该版本没有有效专题，无法恢复为发布状态");
  }

  const productIds = Array.from(new Set(snapshot.relatedProductIds));
  const products =
    productIds.length > 0
      ? await prisma.product.findMany({
          where: { id: { in: productIds } },
          select: { id: true },
        })
      : [];

  const nextSlug = snapshot.slug;
  if (nextSlug !== article.slug) {
    const conflict = await prisma.article.findFirst({
      where: { slug: nextSlug, id: { not: input.articleId } },
      select: { id: true, deletedAt: true },
    });
    if (conflict) {
      throw new ArticleRestoreError(
        "DUPLICATE_SLUG",
        409,
        conflict.deletedAt
          ? "该版本使用的 URL 属于回收站中的文章，请先处理"
          : "该版本使用的 URL 已被其他文章占用"
      );
    }
    const redirectOwner = await prisma.articleSlugRedirect.findUnique({
      where: { oldSlug: nextSlug },
      select: { articleId: true },
    });
    if (redirectOwner && redirectOwner.articleId !== input.articleId) {
      throw new ArticleRestoreError("DUPLICATE_SLUG", 409, "该版本使用的 URL 是其他文章的历史地址");
    }
  }

  const oldTopicSlugs = article.collections.map((entry) => entry.collection.slug);
  const newTopicSlugs = collections.map((entry) => entry.slug);
  const updateData: Prisma.ArticleUpdateManyMutationInput = {
    title: snapshot.title,
    slug: nextSlug,
    excerpt: snapshot.excerpt,
    content,
    coverImage: snapshot.coverImage,
    coverImageAlt: snapshot.coverImageAlt,
    tags: snapshot.tags,
    authorName: snapshot.authorName,
    featured: snapshot.featured,
    order: snapshot.order,
    seoTitle: snapshot.seoTitle,
    seoDescription: snapshot.seoDescription,
    published: nextPublished,
    publishedAt: nextPublishedAt,
    publishedNotifiedAt: null,
  };

  await prisma.$transaction(async (tx) => {
    await createArticleRevision(tx, {
      articleId: input.articleId,
      editorId: input.editorId ?? null,
      editorName: input.editorName ?? null,
      reason: "restore",
      snapshot: buildArticleRevisionSnapshot(article),
    });
    const updated = await tx.article.updateMany({
      where: { id: input.articleId, updatedAt: article.updatedAt },
      data: updateData,
    });
    if (updated.count === 0) {
      throw new ArticleRestoreError("STALE_ARTICLE", 409, "文章已被其他人修改，请刷新页面后重试");
    }

    if (nextSlug !== article.slug) {
      await tx.articleSlugRedirect.upsert({
        where: { oldSlug: article.slug },
        create: { oldSlug: article.slug, articleId: input.articleId },
        update: { articleId: input.articleId },
      });
      await tx.articleSlugRedirect.deleteMany({
        where: { oldSlug: nextSlug, articleId: input.articleId },
      });
    }

    await syncArticleCollections(
      tx,
      input.articleId,
      collections.map((collection) => collection.id)
    );
    await syncArticleProducts(
      tx,
      input.articleId,
      products.map((product) => product.id)
    );
    await syncArticleMediaUsage(
      tx,
      input.articleId,
      collectArticleImageRefs(snapshot.coverImage, content)
    );
  });

  invalidateJournalCache({
    articleSlugs: Array.from(new Set([article.slug, nextSlug])),
    topicSlugs: Array.from(new Set([...oldTopicSlugs, ...newTopicSlugs])),
  });

  const now = new Date();
  const visibleNow = Boolean(nextPublished && nextPublishedAt !== null && nextPublishedAt <= now);
  if (visibleNow) {
    try {
      const qualifiedTopics = await getQualifiedTopicSlugsForArticle(input.articleId);
      pushSearchEngines([
        "/journal",
        journalArticlePath(nextSlug),
        ...qualifiedTopics.map((slug) => journalTopicPath(slug)),
      ]);
      await prisma.article.update({
        where: { id: input.articleId },
        data: { publishedNotifiedAt: now },
      });
    } catch (error) {
      apiConsole.error("[ArticleRestore] 发布通知失败:", error);
    }
  }

  return { slug: nextSlug, title: snapshot.title, visibleNow };
}

/** 供路由层复用：未预期的快照字段问题返回 400 而不是 500 */
export function isArticleRestoreError(error: unknown): error is ArticleRestoreError {
  return error instanceof ArticleRestoreError;
}
