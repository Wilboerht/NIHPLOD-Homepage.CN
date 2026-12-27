import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { parseAdminJsonBody } from "@/lib/request-body";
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
import { canCollectionBeIndexed, invalidateJournalCache } from "@/lib/article-collections";
import { isManagedArticleImageUrl } from "@/lib/article-media";
import { JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION, journalTopicPath } from "@/config/journal";
import { pushSearchEngines } from "@/lib/search-push";
import { UpdateCollectionSchema } from "@/schemas/article-collection";

export const dynamic = "force-dynamic";

class StaleTopicError extends Error {
  constructor() {
    super("STALE_TOPIC");
    this.name = "StaleTopicError";
  }
}

class OrphanedPublishedArticleError extends Error {
  constructor(readonly articleTitle: string) {
    super("ORPHANED_PUBLISHED_ARTICLE");
    this.name = "OrphanedPublishedArticleError";
  }
}

async function countPublishedArticles(collectionId: string): Promise<number> {
  return prisma.articleCollectionItem.count({
    where: {
      collectionId,
      article: { published: true, publishedAt: { lte: new Date() }, deletedAt: null },
    },
  });
}

// GET /api/admin/topics/[id] - 专题详情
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：专题查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const collection = await prisma.articleCollection.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        title: true,
        subtitle: true,
        description: true,
        coverImage: true,
        coverImageAlt: true,
        featured: true,
        indexable: true,
        order: true,
        createdAt: true,
        updatedAt: true,
        items: {
          orderBy: [{ order: "asc" }],
          select: {
            article: {
              select: {
                id: true,
                title: true,
                slug: true,
                published: true,
                publishedAt: true,
                updatedAt: true,
              },
            },
          },
        },
      },
    });

    if (!collection) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "专题不存在" } },
        { status: 404 }
      );
    }

    const now = new Date();
    const publishedCount = collection.items.filter(
      (item) =>
        item.article.published && item.article.publishedAt && item.article.publishedAt <= now
    ).length;

    return NextResponse.json({
      success: true,
      data: {
        ...collection,
        createdAt: collection.createdAt.toISOString(),
        updatedAt: collection.updatedAt.toISOString(),
        items: collection.items.map((item) => ({
          ...item.article,
          publishedAt: item.article.publishedAt?.toISOString() ?? null,
          updatedAt: item.article.updatedAt.toISOString(),
        })),
        articleIds: collection.items.map((item) => item.article.id),
        publishedCount,
        canIndex: canCollectionBeIndexed(collection, publishedCount),
      },
    });
  } catch (error) {
    apiConsole.error("获取品牌动态专题详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取专题详情失败" } },
      { status: 500 }
    );
  }
}

// PATCH /api/admin/topics/[id] - 更新专题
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：专题编辑" } },
        { status: 403 }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const validated = UpdateCollectionSchema.parse(bodyResult.data);

    const existing = await prisma.articleCollection.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "专题不存在" } },
        { status: 404 }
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
          error: { code: "STALE_TOPIC", message: "专题已被其他人修改，请刷新页面后重试" },
        },
        { status: 409 }
      );
    }

    if (validated.slug !== undefined && validated.slug !== existing.slug) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "SLUG_IMMUTABLE", message: "专题 URL 创建后不可修改" },
        },
        { status: 400 }
      );
    }

    const nextFeatured = validated.featured ?? existing.featured;
    const nextIndexable = validated.indexable ?? existing.indexable;
    const nextDescription =
      validated.description !== undefined ? validated.description : existing.description;
    const nextCoverImage =
      validated.coverImage !== undefined ? validated.coverImage : existing.coverImage;

    if (nextCoverImage && !isManagedArticleImageUrl(nextCoverImage)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_IMAGE_URL",
            message: "封面图需上传到站内媒体库（/uploads/articles/ 或自有 OSS）",
          },
        },
        { status: 400 }
      );
    }

    if (nextIndexable && (nextDescription?.length ?? 0) < JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: `开启索引前请填写至少 ${JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION} 字的专题导语`,
          },
        },
        { status: 400 }
      );
    }
    if (nextFeatured && !nextCoverImage) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "首页精选专题需要上传封面图" },
        },
        { status: 400 }
      );
    }

    let articleIds: string[] | undefined;
    if (validated.articleIds !== undefined) {
      articleIds = Array.from(new Set(validated.articleIds));
      const count = await prisma.article.count({ where: { id: { in: articleIds } } });
      if (count !== articleIds.length) {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_ARTICLE", message: "部分文章不存在" } },
          { status: 400 }
        );
      }
    }

    const updateData: Prisma.ArticleCollectionUpdateInput = {};
    if (validated.title !== undefined) updateData.title = validated.title;
    if (validated.subtitle !== undefined) updateData.subtitle = validated.subtitle;
    if (validated.description !== undefined) updateData.description = validated.description;
    if (validated.coverImage !== undefined) updateData.coverImage = validated.coverImage;
    if (validated.coverImageAlt !== undefined) updateData.coverImageAlt = validated.coverImageAlt;
    if (validated.featured !== undefined) updateData.featured = validated.featured;
    if (validated.indexable !== undefined) updateData.indexable = validated.indexable;
    if (validated.order !== undefined) updateData.order = validated.order;

    const updateManyData = {
      ...(updateData as Prisma.ArticleCollectionUpdateManyMutationInput),
      ...(articleIds !== undefined ? { updatedAt: new Date() } : {}),
    };

    const updated = await prisma.$transaction(async (tx) => {
      // 条件更新：以读取到的 updatedAt 作为版本号，避免并发保存静默覆盖
      if (Object.keys(updateManyData).length > 0) {
        const updateResult = await tx.articleCollection.updateMany({
          where: { id, updatedAt: expectedUpdatedAt ?? existing.updatedAt },
          data: updateManyData,
        });
        if (updateResult.count === 0) throw new StaleTopicError();
      }

      if (articleIds !== undefined) {
        const currentItems = await tx.articleCollectionItem.findMany({
          where: { collectionId: id },
          select: {
            articleId: true,
            article: { select: { title: true, published: true } },
          },
        });
        const nextIds = new Set(articleIds);
        const removedPublished = currentItems.filter(
          (item) => !nextIds.has(item.articleId) && item.article.published
        );
        if (removedPublished.length > 0) {
          const stillAssigned = await tx.articleCollectionItem.findMany({
            where: {
              articleId: { in: removedPublished.map((item) => item.articleId) },
              collectionId: { not: id },
            },
            select: { articleId: true },
          });
          const stillAssignedIds = new Set(stillAssigned.map((item) => item.articleId));
          const orphaned = removedPublished.find((item) => !stillAssignedIds.has(item.articleId));
          if (orphaned) throw new OrphanedPublishedArticleError(orphaned.article.title);
        }

        await tx.articleCollectionItem.deleteMany({ where: { collectionId: id } });
        if (articleIds.length > 0) {
          await tx.articleCollectionItem.createMany({
            data: articleIds.map((articleId, index) => ({
              collectionId: id,
              articleId,
              order: index,
            })),
          });
        }

        // 最终不变量：本次受影响的已发布文章必须仍归属至少一个专题
        const affectedArticleIds = Array.from(
          new Set([...currentItems.map((item) => item.articleId), ...articleIds])
        );
        const orphan = await tx.article.findFirst({
          where: {
            id: { in: affectedArticleIds },
            published: true,
            collections: { none: {} },
          },
          select: { title: true },
        });
        if (orphan) throw new OrphanedPublishedArticleError(orphan.title);
      }

      return tx.articleCollection.findUniqueOrThrow({ where: { id } });
    });

    const publishedCount = await countPublishedArticles(id);
    const canIndex = canCollectionBeIndexed(updated, publishedCount);

    invalidateJournalCache({ topicSlugs: [updated.slug] });
    if (canIndex) {
      pushSearchEngines([journalTopicPath(updated.slug)]);
    }

    createAuditLog({
      action: "update_collection",
      targetType: "article_collection",
      targetId: updated.id,
      detail: {
        fields: Object.keys(updateData),
        articleIdsProvided: validated.articleIds !== undefined,
        featured: updated.featured,
        indexable: updated.indexable,
      },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
        publishedCount,
        canIndex,
      },
    });
  } catch (error) {
    if (error instanceof StaleTopicError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "STALE_TOPIC", message: "专题已被其他人修改，请刷新页面后重试" },
        },
        { status: 409 }
      );
    }
    if (error instanceof OrphanedPublishedArticleError) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ARTICLE_REQUIRES_TOPIC",
            message: `「${error.articleTitle}」已发布，至少需要保留一个专题；请先在该文章中调整归属`,
          },
        },
        { status: 409 }
      );
    }
    apiConsole.error("更新品牌动态专题失败:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新专题失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/topics/[id] - 删除专题（需二次验证；专题内有文章时拒绝）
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：专题删除" } },
        { status: 403 }
      );
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const bodyResult = await parseAdminJsonBody(request);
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

    const existing = await prisma.articleCollection.findUnique({
      where: { id },
      select: { id: true, title: true, slug: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "专题不存在" } },
        { status: 404 }
      );
    }

    // 条件删除 + 强审计同一事务：把“无文章”作为删除条件，避免计数后并发加入文章被级联删除
    const deleted = await prisma.$transaction(async (tx) => {
      const result = await tx.articleCollection.deleteMany({
        where: { id, items: { none: {} } },
      });
      if (result.count > 0) {
        await createAuditLogTx(tx, {
          action: "delete_collection",
          targetType: "article_collection",
          targetId: id,
          targetLabel: existing.title,
          detail: { title: existing.title, slug: existing.slug, reason },
          reason,
          ...adminAuditContext(admin, request, { authMethod: "step_up" }),
        });
      }
      return result;
    });
    if (deleted.count === 0) {
      const stillThere = await prisma.articleCollection.findUnique({
        where: { id },
        select: { _count: { select: { items: true } } },
      });
      if (!stillThere) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "专题不存在" } },
          { status: 404 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "HAS_ARTICLES",
            message: `该专题下还有 ${stillThere._count.items} 篇文章，请先移除文章后再删除`,
          },
        },
        { status: 409 }
      );
    }

    invalidateJournalCache({ topicSlugs: [existing.slug] });

    return NextResponse.json({ success: true, data: { message: "专题已删除" } });
  } catch (error) {
    apiConsole.error("删除品牌动态专题失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除专题失败" } },
      { status: 500 }
    );
  }
}
