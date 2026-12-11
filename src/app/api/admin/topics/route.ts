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
import { canCollectionBeIndexed, invalidateJournalCache } from "@/lib/article-collections";
import { isManagedArticleImageUrl } from "@/lib/article-media";
import {
  JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES,
  JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION,
  journalTopicPath,
} from "@/config/journal";
import { pushSearchEngines } from "@/lib/search-push";
import { CreateCollectionSchema } from "@/schemas/article-collection";

export const dynamic = "force-dynamic";

// GET /api/admin/topics - 专题列表
export async function GET(request: NextRequest) {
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

    const { searchParams } = new URL(request.url);
    const rawPage = parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage) ? Math.min(Math.max(1, rawPage), 1000) : 1;
    const rawPageSize = parseInt(searchParams.get("pageSize") || "10", 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(Math.max(1, rawPageSize), 100) : 10;
    const search = searchParams.get("search");
    const allowedSortBy = ["order", "updatedAt", "title"] as const;
    const sortByRaw = searchParams.get("sortBy") ?? "";
    const sortBy = (allowedSortBy as readonly string[]).includes(sortByRaw)
      ? (sortByRaw as (typeof allowedSortBy)[number])
      : "order";
    const sortOrder =
      searchParams.get("sortOrder") === "desc"
        ? ("desc" as const)
        : sortBy === "order"
          ? ("asc" as const)
          : ("desc" as const);

    if (search && search.length > 100) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "搜索关键词过长" } },
        { status: 400 }
      );
    }

    const where: Prisma.ArticleCollectionWhereInput = {};
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { slug: { contains: search, mode: "insensitive" } },
        { subtitle: { contains: search, mode: "insensitive" } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.articleCollection.count({ where }),
      prisma.articleCollection.findMany({
        where,
        orderBy: [
          { [sortBy]: sortOrder },
          ...(sortBy === "order" ? [{ createdAt: "asc" as const }] : []),
          { id: "asc" as const },
        ] as Prisma.ArticleCollectionOrderByWithRelationInput[],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          slug: true,
          title: true,
          subtitle: true,
          description: true,
          coverImage: true,
          featured: true,
          indexable: true,
          order: true,
          updatedAt: true,
          _count: {
            select: {
              items: {
                where: {
                  article: { published: true, publishedAt: { lte: new Date() }, deletedAt: null },
                },
              },
            },
          },
          items: { select: { articleId: true } },
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: rows.map((row) => {
          const publishedCount = row._count.items;
          const canIndex = canCollectionBeIndexed(row, publishedCount);
          const descriptionLength = row.description?.trim().length ?? 0;
          const indexState = canIndex
            ? "INDEXABLE"
            : !row.indexable
              ? "DISABLED"
              : descriptionLength < JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION
                ? "DESCRIPTION_TOO_SHORT"
                : publishedCount < JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES
                  ? "NOT_ENOUGH_PUBLISHED"
                  : "UNKNOWN";
          return {
            id: row.id,
            slug: row.slug,
            title: row.title,
            subtitle: row.subtitle,
            coverImage: row.coverImage,
            featured: row.featured,
            indexable: row.indexable,
            order: row.order,
            updatedAt: row.updatedAt.toISOString(),
            publishedCount,
            itemCount: row.items.length,
            canIndex,
            indexState,
          };
        }),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      },
    });
  } catch (error) {
    apiConsole.error("获取品牌动态专题列表失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取专题列表失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/topics - 创建专题
export async function POST(request: NextRequest) {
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

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const validated = CreateCollectionSchema.parse(bodyResult.data);

    if (validated.coverImage && !isManagedArticleImageUrl(validated.coverImage)) {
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

    const slugConflict = await prisma.articleCollection.findUnique({
      where: { slug: validated.slug },
      select: { id: true },
    });
    if (slugConflict) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "专题 URL 别名已被使用" } },
        { status: 409 }
      );
    }

    let order = validated.order;
    if (order === undefined) {
      const maxOrder = await prisma.articleCollection.aggregate({ _max: { order: true } });
      order = (maxOrder._max.order || 0) + 1;
    }

    const collection = await prisma.articleCollection.create({
      data: {
        slug: validated.slug,
        title: validated.title,
        subtitle: validated.subtitle,
        description: validated.description,
        coverImage: validated.coverImage,
        coverImageAlt: validated.coverImageAlt,
        featured: validated.featured,
        indexable: validated.indexable,
        order,
      },
    });

    invalidateJournalCache({ topicSlugs: [collection.slug] });

    if (canCollectionBeIndexed(collection, 0)) {
      pushSearchEngines([journalTopicPath(collection.slug)]);
    }

    createAuditLog({
      action: "create_collection",
      targetType: "article_collection",
      targetId: collection.id,
      detail: {
        title: collection.title,
        slug: collection.slug,
        featured: collection.featured,
        indexable: collection.indexable,
      },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        ...collection,
        createdAt: collection.createdAt.toISOString(),
        updatedAt: collection.updatedAt.toISOString(),
        publishedCount: 0,
        canIndex: false,
      },
    });
  } catch (error) {
    apiConsole.error("创建品牌动态专题失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建专题失败" } },
      { status: 500 }
    );
  }
}
