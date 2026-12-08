import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { parseAdminJsonBody } from "@/lib/request-body";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { canCollectionBeIndexed, invalidateJournalCache } from "@/lib/article-collections";
import { isManagedArticleImageUrl } from "@/lib/article-media";
import { JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION, journalTopicPath } from "@/config/journal";
import { pushSearchEngines } from "@/lib/search-push";
import { UpdateCollectionSchema } from "@/schemas/article-collection";

export const dynamic = "force-dynamic";

async function countPublishedArticles(collectionId: string): Promise<number> {
  return prisma.articleCollectionItem.count({
    where: {
      collectionId,
      article: { published: true, publishedAt: { lte: new Date() } },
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

    const updated = await prisma.$transaction(async (tx) => {
      const collection = await tx.articleCollection.update({ where: { id }, data: updateData });
      if (articleIds !== undefined) {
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
      }
      return collection;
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

    const existing = await prisma.articleCollection.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        slug: true,
        _count: { select: { items: true } },
      },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "专题不存在" } },
        { status: 404 }
      );
    }

    if (existing._count.items > 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "HAS_ARTICLES",
            message: `该专题下还有 ${existing._count.items} 篇文章，请先移除文章后再删除`,
          },
        },
        { status: 409 }
      );
    }

    await prisma.articleCollection.delete({ where: { id } });

    invalidateJournalCache({ topicSlugs: [existing.slug] });

    createAuditLog({
      action: "delete_collection",
      targetType: "article_collection",
      targetId: id,
      detail: { title: existing.title, slug: existing.slug },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({ success: true, data: { message: "专题已删除" } });
  } catch (error) {
    apiConsole.error("删除品牌动态专题失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除专题失败" } },
      { status: 500 }
    );
  }
}
