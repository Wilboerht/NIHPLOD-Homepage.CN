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
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { findInvalidArticleImageUrl } from "@/lib/article-media";
import {
  invalidateJournalCache,
  syncArticleCollections,
  syncArticleProducts,
} from "@/lib/article-collections";
import { getQualifiedTopicSlugsForArticle, buildExcerptFromContent } from "@/lib/articles";
import { pushSearchEngines } from "@/lib/search-push";
import { CreateArticleSchema, hasMeaningfulContent } from "@/schemas/article";
import { journalArticlePath, journalTopicPath } from "@/config/journal";

export const dynamic = "force-dynamic";

async function resolveCollections(collectionIds: string[]) {
  const uniqueIds = Array.from(new Set(collectionIds));
  if (uniqueIds.length === 0) return [];
  const collections = await prisma.articleCollection.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, slug: true },
  });
  return collections;
}

async function resolveProducts(productIds: string[]) {
  const uniqueIds = Array.from(new Set(productIds));
  if (uniqueIds.length === 0) return [];
  const products = await prisma.product.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true },
  });
  return products;
}

// GET /api/admin/articles - 文章列表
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：文章查看" } },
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
    const status = searchParams.get("status");
    const topic = searchParams.get("topic");
    const search = searchParams.get("search");

    if (search && search.length > 100) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "搜索关键词过长" } },
        { status: 400 }
      );
    }

    const where: Prisma.ArticleWhereInput = {};
    if (status === "published") where.published = true;
    else if (status === "draft") where.published = false;
    if (topic) where.collections = { some: { collection: { slug: topic } } };
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { slug: { contains: search, mode: "insensitive" } },
        { excerpt: { contains: search, mode: "insensitive" } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.article.count({ where }),
      prisma.article.findMany({
        where,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          slug: true,
          title: true,
          excerpt: true,
          coverImage: true,
          tags: true,
          published: true,
          publishedAt: true,
          featured: true,
          createdAt: true,
          updatedAt: true,
          collections: {
            select: { collection: { select: { slug: true, title: true } } },
          },
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: items.map((item) => ({
          ...item,
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString(),
          publishedAt: item.publishedAt?.toISOString() ?? null,
          collections: item.collections.map((entry) => entry.collection),
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      },
    });
  } catch (error) {
    apiConsole.error("获取品牌动态文章列表失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取文章列表失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/articles - 创建文章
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：文章编辑" } },
        { status: 403 }
      );
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const validated = CreateArticleSchema.parse(bodyResult.data);

    if (validated.published && !hasMeaningfulContent(validated.content)) {
      return NextResponse.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "发布前请填写正文内容" } },
        { status: 400 }
      );
    }

    const [collections, products] = await Promise.all([
      resolveCollections(validated.collectionIds),
      resolveProducts(validated.relatedProductIds),
    ]);
    if (collections.length !== new Set(validated.collectionIds).size) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_TOPIC", message: "部分专题不存在，请刷新后重试" },
        },
        { status: 400 }
      );
    }
    if (products.length !== new Set(validated.relatedProductIds).size) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PRODUCT", message: "部分关联产品不存在" } },
        { status: 400 }
      );
    }

    const sanitizedContent = sanitizeArticleHtml(validated.content);
    const invalidImage = findInvalidArticleImageUrl({
      coverImage: validated.coverImage,
      content: sanitizedContent,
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

    const slugConflict = await prisma.article.findUnique({
      where: { slug: validated.slug },
      select: { id: true },
    });
    if (slugConflict) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "URL 别名已被使用" } },
        { status: 409 }
      );
    }

    const redirectConflict = await prisma.articleSlugRedirect.findUnique({
      where: { oldSlug: validated.slug },
      select: { id: true },
    });
    if (redirectConflict) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "DUPLICATE_SLUG", message: "该 URL 是其他文章的历史地址" },
        },
        { status: 409 }
      );
    }

    const excerpt =
      validated.excerpt && validated.excerpt.trim()
        ? validated.excerpt
        : buildExcerptFromContent(sanitizedContent, 150);

    const article = await prisma.$transaction(async (tx) => {
      const created = await tx.article.create({
        data: {
          title: validated.title,
          slug: validated.slug,
          excerpt: excerpt || null,
          content: sanitizedContent,
          coverImage: validated.coverImage,
          coverImageAlt: validated.coverImageAlt,
          tags: validated.tags,
          authorName: validated.authorName,
          featured: validated.featured,
          order: validated.order ?? 0,
          seoTitle: validated.seoTitle,
          seoDescription: validated.seoDescription,
          published: validated.published,
          publishedAt: validated.published ? new Date() : null,
        },
      });
      await syncArticleCollections(tx, created.id, validated.collectionIds);
      await syncArticleProducts(tx, created.id, validated.relatedProductIds);
      return created;
    });

    const qualifiedTopics = article.published
      ? await getQualifiedTopicSlugsForArticle(article.id)
      : [];

    invalidateJournalCache({
      articleSlugs: [article.slug],
      topicSlugs: collections.map((collection) => collection.slug),
    });

    if (article.published) {
      pushSearchEngines([
        "/journal",
        journalArticlePath(article.slug),
        ...qualifiedTopics.map((slug) => journalTopicPath(slug)),
      ]);
    }

    createAuditLog({
      action: "create_article",
      targetType: "article",
      targetId: article.id,
      detail: {
        title: article.title,
        slug: article.slug,
        published: article.published,
        collectionIds: validated.collectionIds,
      },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        ...article,
        createdAt: article.createdAt.toISOString(),
        updatedAt: article.updatedAt.toISOString(),
        publishedAt: article.publishedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    apiConsole.error("创建品牌动态文章失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建文章失败" } },
      { status: 500 }
    );
  }
}
