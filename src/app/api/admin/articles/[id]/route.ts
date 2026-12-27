import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { parseAdminJsonBody as parseAdminBody } from "@/lib/request-body";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog, createAuditLogTx } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { findInvalidArticleImageUrl } from "@/lib/article-media";
import { collectArticleImageRefs, syncArticleMediaUsage } from "@/lib/article-media-assets";
import { buildArticleRevisionSnapshot, createArticleRevision } from "@/lib/article-revisions";
import { purgeArticle, softDeleteArticle } from "@/lib/article-deletion";
import {
  invalidateJournalCache,
  syncArticleCollections,
  syncArticleProducts,
} from "@/lib/article-collections";
import { getQualifiedTopicSlugsForArticle, buildExcerptFromContent } from "@/lib/articles";
import { pushSearchEngines } from "@/lib/search-push";
import { UpdateArticleSchema, hasMeaningfulContent } from "@/schemas/article";
import { journalArticlePath, journalTopicPath } from "@/config/journal";

export const dynamic = "force-dynamic";

class StaleArticleError extends Error {
  constructor() {
    super("STALE_ARTICLE");
    this.name = "StaleArticleError";
  }
}

async function resolveCollections(collectionIds: string[]) {
  const uniqueIds = Array.from(new Set(collectionIds));
  if (uniqueIds.length === 0) return [];
  return prisma.articleCollection.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, slug: true },
  });
}

async function resolveProducts(productIds: string[]) {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) return [];
  return prisma.product.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true },
  });
}

function serializeArticle(article: {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  coverImageAlt: string | null;
  tags: string[];
  authorName: string | null;
  published: boolean;
  publishedAt: Date | null;
  publishedNotifiedAt?: Date | null;
  deletedAt?: Date | null;
  featured: boolean;
  order: number;
  seoTitle: string | null;
  seoDescription: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...article,
    createdAt: article.createdAt.toISOString(),
    updatedAt: article.updatedAt.toISOString(),
    publishedAt: article.publishedAt?.toISOString() ?? null,
    publishedNotifiedAt: article.publishedNotifiedAt?.toISOString() ?? null,
    deletedAt: article.deletedAt?.toISOString() ?? null,
  };
}

// GET /api/admin/articles/[id] - 文章详情（编辑表单）
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "articles:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：文章查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const article = await prisma.article.findUnique({
      where: { id },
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
        published: true,
        publishedAt: true,
        deletedAt: true,
        featured: true,
        order: true,
        seoTitle: true,
        seoDescription: true,
        createdAt: true,
        updatedAt: true,
        collections: {
          select: { collectionId: true, collection: { select: { slug: true, title: true } } },
        },
        relatedProducts: {
          orderBy: { order: "asc" },
          select: { productId: true },
        },
      },
    });

    if (!article) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "文章不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        ...serializeArticle(article),
        collectionIds: article.collections.map((entry) => entry.collectionId),
        collections: article.collections.map((entry) => entry.collection),
        relatedProductIds: article.relatedProducts.map((entry) => entry.productId),
      },
    });
  } catch (error) {
    apiConsole.error("获取品牌动态文章详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取文章详情失败" } },
      { status: 500 }
    );
  }
}

// PATCH /api/admin/articles/[id] - 更新文章
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "articles:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：文章编辑" } },
        { status: 403 }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const bodyResult = await parseAdminBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const validated = UpdateArticleSchema.parse(bodyResult.data);

    const existing = await prisma.article.findUnique({
      where: { id },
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
        published: true,
        publishedAt: true,
        publishedNotifiedAt: true,
        deletedAt: true,
        featured: true,
        order: true,
        seoTitle: true,
        seoDescription: true,
        createdAt: true,
        updatedAt: true,
        collections: {
          select: { collectionId: true, collection: { select: { slug: true } } },
        },
        relatedProducts: {
          orderBy: { order: "asc" },
          select: { productId: true },
        },
      },
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "文章不存在" } },
        { status: 404 }
      );
    }
    if (existing.deletedAt) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ARTICLE_IN_RECYCLE_BIN", message: "文章在回收站中，请先恢复后再编辑" },
        },
        { status: 409 }
      );
    }

    const expectedUpdatedAt = validated.expectedUpdatedAt
      ? new Date(validated.expectedUpdatedAt)
      : null;
    if (expectedUpdatedAt && Number.isNaN(expectedUpdatedAt.getTime())) {
      return NextResponse.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "版本参数无效" } },
        { status: 400 }
      );
    }
    if (expectedUpdatedAt && expectedUpdatedAt.getTime() !== existing.updatedAt.getTime()) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "STALE_ARTICLE",
            message: "文章已被其他人修改，请刷新页面后重试",
          },
        },
        { status: 409 }
      );
    }

    const nextSlug = validated.slug ?? existing.slug;
    const slugChanged = nextSlug !== existing.slug;

    if (validated.slug !== undefined && slugChanged) {
      const slugConflict = await prisma.article.findFirst({
        where: { slug: nextSlug, id: { not: id } },
        select: { id: true, deletedAt: true },
      });
      if (slugConflict) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "DUPLICATE_SLUG",
              message: slugConflict.deletedAt
                ? "该 URL 属于回收站中的文章，请先恢复或彻底删除"
                : "URL 别名已被使用",
            },
          },
          { status: 409 }
        );
      }
      const redirectOwner = await prisma.articleSlugRedirect.findUnique({
        where: { oldSlug: nextSlug },
        select: { articleId: true },
      });
      if (redirectOwner && redirectOwner.articleId !== id) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "DUPLICATE_SLUG", message: "该 URL 是其他文章的历史地址" },
          },
          { status: 409 }
        );
      }
    }

    const finalContent =
      validated.content !== undefined ? sanitizeArticleHtml(validated.content) : existing.content;
    const finalCoverImage =
      validated.coverImage !== undefined ? validated.coverImage : existing.coverImage;

    const invalidImage = findInvalidArticleImageUrl({
      coverImage: finalCoverImage,
      content: finalContent,
    });
    if (invalidImage) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_IMAGE_URL",
            message: "图片地址不合法，请通过编辑器上传到站内媒体库",
          },
        },
        { status: 400 }
      );
    }

    const oldCollections = existing.collections.map((entry) => entry.collection);
    const newCollections =
      validated.collectionIds !== undefined
        ? await resolveCollections(validated.collectionIds)
        : oldCollections.map((collection) => ({ id: "", slug: collection.slug }));

    if (
      validated.collectionIds !== undefined &&
      newCollections.length !== new Set(validated.collectionIds).size
    ) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_TOPIC", message: "部分专题不存在，请刷新后重试" },
        },
        { status: 400 }
      );
    }

    if (validated.relatedProductIds !== undefined) {
      const products = await resolveProducts(validated.relatedProductIds);
      if (products.length !== new Set(validated.relatedProductIds).size) {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_PRODUCT", message: "部分关联产品不存在" } },
          { status: 400 }
        );
      }
    }

    const nextPublished = validated.published ?? existing.published;
    const nextCollectionIds =
      validated.collectionIds ?? existing.collections.map((entry) => entry.collectionId);

    if (nextPublished) {
      if (!hasMeaningfulContent(finalContent)) {
        return NextResponse.json(
          { success: false, error: { code: "VALIDATION_ERROR", message: "发布前请填写正文内容" } },
          { status: 400 }
        );
      }
      if (nextCollectionIds.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "VALIDATION_ERROR", message: "发布前请至少选择一个专题" },
          },
          { status: 400 }
        );
      }
    }

    const updateData: Prisma.ArticleUpdateInput = {};
    if (validated.title !== undefined) updateData.title = validated.title;
    if (validated.slug !== undefined) updateData.slug = validated.slug;
    if (validated.content !== undefined) updateData.content = finalContent;
    if (validated.coverImage !== undefined) updateData.coverImage = validated.coverImage;
    if (validated.coverImageAlt !== undefined) updateData.coverImageAlt = validated.coverImageAlt;
    if (validated.tags !== undefined) updateData.tags = validated.tags;
    if (validated.authorName !== undefined) updateData.authorName = validated.authorName;
    if (validated.featured !== undefined) updateData.featured = validated.featured;
    if (validated.order !== undefined) updateData.order = validated.order;
    if (validated.seoTitle !== undefined) updateData.seoTitle = validated.seoTitle;
    if (validated.seoDescription !== undefined) {
      updateData.seoDescription = validated.seoDescription;
    }
    const requestedPublishedAt =
      validated.publishedAt !== undefined
        ? validated.publishedAt
          ? new Date(validated.publishedAt)
          : null
        : undefined;

    if (validated.published !== undefined) updateData.published = validated.published;

    if (!nextPublished) {
      updateData.published = false;
      updateData.publishedAt = null;
      updateData.publishedNotifiedAt = null;
    } else {
      updateData.published = true;
      const nextPublishedAt =
        requestedPublishedAt !== undefined && requestedPublishedAt !== null
          ? requestedPublishedAt
          : (existing.publishedAt ?? new Date());
      updateData.publishedAt = nextPublishedAt;
      const publishTimeChanged =
        !existing.publishedAt || existing.publishedAt.getTime() !== nextPublishedAt.getTime();
      if (publishTimeChanged || !existing.published) {
        updateData.publishedNotifiedAt = null;
      }
    }

    if (validated.excerpt !== undefined) {
      updateData.excerpt = validated.excerpt?.trim()
        ? validated.excerpt
        : buildExcerptFromContent(finalContent, 150) || null;
    } else if (validated.content !== undefined && !existing.excerpt) {
      updateData.excerpt = buildExcerptFromContent(finalContent, 150) || null;
    }

    const hasRelatedUpdates =
      validated.collectionIds !== undefined || validated.relatedProductIds !== undefined;
    if (Object.keys(updateData).length === 0 && !slugChanged && !hasRelatedUpdates) {
      return NextResponse.json({ success: true, data: serializeArticle(existing) });
    }

    const updated = await prisma.$transaction(async (tx) => {
      await createArticleRevision(tx, {
        articleId: id,
        editorId: admin.id,
        editorName: admin.name,
        reason: "update",
        snapshot: buildArticleRevisionSnapshot(existing),
      });
      // 条件更新：以读取到的 updatedAt 作为版本号，避免并发保存静默覆盖
      const updateResult = await tx.article.updateMany({
        where: { id, updatedAt: expectedUpdatedAt ?? existing.updatedAt },
        data: updateData as Prisma.ArticleUpdateManyMutationInput,
      });
      if (updateResult.count === 0) throw new StaleArticleError();
      const article = await tx.article.findUniqueOrThrow({ where: { id } });

      if (slugChanged) {
        await tx.articleSlugRedirect.upsert({
          where: { oldSlug: existing.slug },
          create: { oldSlug: existing.slug, articleId: id },
          update: { articleId: id },
        });
        // 运营把 slug 改回某个历史地址时，移除指向本文章的重定向，避免自跳
        await tx.articleSlugRedirect.deleteMany({
          where: { oldSlug: nextSlug, articleId: id },
        });
      }

      if (validated.collectionIds !== undefined) {
        await syncArticleCollections(tx, id, validated.collectionIds);
      }
      if (validated.relatedProductIds !== undefined) {
        await syncArticleProducts(tx, id, validated.relatedProductIds);
      }

      await syncArticleMediaUsage(tx, id, collectArticleImageRefs(finalCoverImage, finalContent));

      return article;
    });

    const topicSlugs = Array.from(
      new Set([
        ...oldCollections.map((collection) => collection.slug),
        ...newCollections.map((collection) => collection.slug),
      ])
    );

    invalidateJournalCache({
      articleSlugs: Array.from(new Set([existing.slug, updated.slug])),
      topicSlugs,
    });

    const now = new Date();
    const visibleNow =
      updated.published && updated.publishedAt !== null && updated.publishedAt <= now;
    if (visibleNow) {
      const qualifiedTopics = await getQualifiedTopicSlugsForArticle(updated.id);
      pushSearchEngines([
        "/journal",
        journalArticlePath(updated.slug),
        ...qualifiedTopics.map((slug) => journalTopicPath(slug)),
      ]);
      await prisma.article
        .update({ where: { id }, data: { publishedNotifiedAt: now } })
        .catch((error) => apiConsole.error("[Article] 记录发布通知时间失败:", error));
    }

    createAuditLog({
      action: "update_article",
      targetType: "article",
      targetId: updated.id,
      detail: {
        fields: Object.keys(updateData),
        slugChanged,
        previousSlug: existing.slug,
        published: updated.published,
        publishedAt: updated.publishedAt?.toISOString() ?? null,
        collectionIds: validated.collectionIds,
      },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: serializeArticle(updated),
    });
  } catch (error) {
    if (error instanceof StaleArticleError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "STALE_ARTICLE", message: "文章已被其他人修改，请刷新页面后重试" },
        },
        { status: 409 }
      );
    }
    apiConsole.error("更新品牌动态文章失败:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "URL 别名已被使用" } },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新文章失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/articles/[id] - 删除文章（需二次验证）
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "articles:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：文章删除" } },
        { status: 403 }
      );
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const purge = request.nextUrl.searchParams.get("purge") === "1";
    const bodyResult = await parseAdminBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsedBody = z
      .object({ reason: z.string().trim().min(2, "请填写删除原因").max(200) })
      .safeParse(bodyResult.data);
    if (!parsedBody.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "REASON_REQUIRED",
            message: parsedBody.error.issues[0]?.message || "请填写删除原因",
          },
        },
        { status: 400 }
      );
    }
    const reason = parsedBody.data.reason;

    const existing = await prisma.article.findUnique({
      where: { id },
      select: { id: true, title: true, slug: true, deletedAt: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "文章不存在" } },
        { status: 404 }
      );
    }

    if (purge && !existing.deletedAt) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ARTICLE_NOT_IN_RECYCLE_BIN", message: "请先移入回收站后再彻底删除" },
        },
        { status: 400 }
      );
    }

    const auditInTx = async (tx: Prisma.TransactionClient) => {
      await createAuditLogTx(tx, {
        action: "delete_article",
        targetType: "article",
        targetId: id,
        targetLabel: existing.title,
        detail: {
          title: existing.title,
          slug: existing.slug,
          softDelete: !purge,
          purged: purge,
          reason,
        },
        reason,
        ...adminAuditContext(admin, request, { authMethod: "step_up" }),
      });
    };
    const result = purge
      ? await purgeArticle(id, { inTransaction: auditInTx })
      : await softDeleteArticle(
          id,
          { editorId: admin.id, editorName: admin.name },
          { inTransaction: auditInTx }
        );
    if (!result) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "文章不存在" } },
        { status: 404 }
      );
    }

    pushSearchEngines(["/journal", ...result.topicSlugs.map((slug) => journalTopicPath(slug))]);

    return NextResponse.json({
      success: true,
      data: { message: purge ? "文章已彻底删除" : "文章已移入回收站" },
    });
  } catch (error) {
    apiConsole.error("删除品牌动态文章失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除文章失败" } },
      { status: 500 }
    );
  }
}
