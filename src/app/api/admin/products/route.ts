import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import prisma from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { toGeoFaqsJson } from "@/lib/prisma-json";
import { z } from "zod";
import { ProductSchema } from "@/schemas/product";
import { createAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { sanitizeHtml } from "@/lib/html-sanitize";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { normalizePurchaseLink } from "@/lib/purchase-platforms";
import { pushSearchEngines } from "@/lib/search-push";
import { JOURNAL_TAG, LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { scheduleAdvisorProductSync } from "@/lib/advisor-product-sync";
import {
  collectProductImageUrls,
  findReusedProductImageUrl,
  isManagedProductImageUrl,
} from "@/lib/product-media";
import { parseAdminJsonBody } from "@/lib/request-body";

// 查询参数 Schema
const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  categoryId: z.string().optional(),
  status: z.enum(["all", "published", "draft"]).default("all"),
  ai: z.enum(["all", "enabled", "disabled"]).default("all"),
  search: z.string().max(100).optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "name", "order", "price"]).default("order"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

// GET /api/admin/products - 获取产品列表
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    // 验证认证
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "products:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    // 解析查询参数
    const searchParams = request.nextUrl.searchParams;
    const query = QuerySchema.parse({
      page: searchParams.get("page") || 1,
      pageSize: searchParams.get("pageSize") || 10,
      categoryId: searchParams.get("categoryId") || undefined,
      status: searchParams.get("status") || "all",
      ai: searchParams.get("ai") || "all",
      search: searchParams.get("search") || undefined,
      sortBy: searchParams.get("sortBy") || "order",
      sortOrder: searchParams.get("sortOrder") || "asc",
    });

    // 构建查询条件
    const where: Prisma.ProductWhereInput = {};

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query.status === "published") {
      where.published = true;
    } else if (query.status === "draft") {
      where.published = false;
    }

    if (query.ai === "enabled") {
      where.advisorAiEnabled = true;
      where.published = true;
      where.category = { visible: true };
    } else if (query.ai === "disabled") {
      where.advisorAiEnabled = false;
    }

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: "insensitive" } },
        { nameEn: { contains: query.search, mode: "insensitive" } },
        { slug: { contains: query.search, mode: "insensitive" } },
      ];
    }

    // 并行查询数据和总数
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        include: {
          category: {
            select: { id: true, name: true, slug: true, visible: true },
          },
          images: {
            take: 1,
            orderBy: { order: "asc" },
            select: { id: true, url: true, alt: true },
          },
        },
        orderBy: [{ [query.sortBy]: query.sortOrder }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.product.count({ where }),
    ]);

    // 格式化响应数据
    const formattedProducts = products.map((product) => ({
      id: product.id,
      name: product.name,
      nameEn: product.nameEn,
      slug: product.slug,
      price: Number(product.price),
      capacity: product.capacity,
      category: product.category,
      image: product.images[0] || null,
      published: product.published,
      effectivePublished: product.published && product.category.visible,
      advisorAiEnabled: product.advisorAiEnabled,
      advisorAiEffective: product.published && product.category.visible && product.advisorAiEnabled,
      order: product.order,
      createdAt: product.createdAt.toISOString(),
      updatedAt: product.updatedAt.toISOString(),
    }));

    return NextResponse.json({
      success: true,
      data: {
        products: formattedProducts,
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          total,
          totalPages: Math.ceil(total / query.pageSize),
        },
      },
    });
  } catch (error) {
    apiConsole.error("获取产品列表失败:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取产品列表失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/products - 创建产品
export async function POST(request: NextRequest) {
  // CSRF 保护：非安全方法须校验 CSRF Token（纵深防御）
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "products:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品编辑" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    const validated = ProductSchema.parse(body);

    // 图片 URL 归属校验：只允许产品上传目录/自有 OSS，且不能占用其他产品的图片 URL
    const requestedImageUrls = collectProductImageUrls(validated.images);
    const invalidImageUrl = requestedImageUrls.find((url) => !isManagedProductImageUrl(url));
    if (invalidImageUrl) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_IMAGE_URL", message: "产品图片地址不合法，请重新上传" },
        },
        { status: 400 }
      );
    }
    const reusedImageUrl = await findReusedProductImageUrl(requestedImageUrls);
    if (reusedImageUrl) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "IMAGE_URL_IN_USE", message: "该图片已被其他产品使用，请重新上传" },
        },
        { status: 409 }
      );
    }

    // 对 HTML 字段入库前消毒
    const sanitized = {
      ...validated,
      description: sanitizeHtml(validated.description),
      ingredients: sanitizeHtml(validated.ingredients),
      usage: sanitizeHtml(validated.usage),
      purchaseLinks: validated.purchaseLinks?.map((link) => {
        const normalized = normalizePurchaseLink(link);
        return {
          ...normalized,
          platform: sanitizeHtml(normalized.platform),
        };
      }),
    };

    // 检查 slug 是否重复（当前产品或历史重定向占用都不允许）
    const existingSlug = await prisma.product.findUnique({
      where: { slug: validated.slug },
    });
    if (existingSlug) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "URL别名已存在" } },
        { status: 400 }
      );
    }
    const redirectConflict = await prisma.productSlugRedirect.findUnique({
      where: { oldSlug: validated.slug },
      select: { productId: true },
    });
    if (redirectConflict) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "SLUG_REDIRECT_CONFLICT",
            message: "URL别名已被历史重定向占用，请更换",
          },
        },
        { status: 409 }
      );
    }

    // 检查分类是否存在
    const category = await prisma.category.findUnique({
      where: { id: validated.categoryId },
    });
    if (!category) {
      return NextResponse.json(
        { success: false, error: { code: "CATEGORY_NOT_FOUND", message: "分类不存在" } },
        { status: 400 }
      );
    }

    // 创建产品、图片和购买链接
    const product = await prisma.product.create({
      data: {
        name: validated.name,
        nameEn: validated.nameEn,
        slug: validated.slug,
        description: sanitized.description,
        price: sanitized.price,
        capacity: sanitized.capacity,
        origin: sanitized.origin,
        ingredients: sanitized.ingredients,
        usage: sanitized.usage,
        benefits: sanitized.benefits || [],
        order: validated.order,
        published: validated.published,
        advisorAiEnabled: validated.advisorAiEnabled,
        categoryId: validated.categoryId,
        geoFaqs: toGeoFaqsJson(validated.geoFaqs),
        images: {
          create: sanitized.images.map((img, index) => ({
            url: img.url,
            derivedUrls: img.derivedUrls ?? [],
            alt: img.alt,
            order: img.order ?? index,
          })),
        },
        purchaseLinks: sanitized.purchaseLinks?.length
          ? {
              create: sanitized.purchaseLinks.map((link, index) => ({
                platform: link.platform,
                platformKey: link.platformKey,
                url: link.url,
                miniProgramShortLink: link.miniProgramShortLink,
                miniProgramPath: link.miniProgramPath,
                order: link.order ?? index,
              })),
            }
          : undefined,
      },
      include: {
        category: true,
        images: { orderBy: { order: "asc" } },
        purchaseLinks: { orderBy: { order: "asc" } },
      },
    });

    // 取消上传时登记的延迟孤儿删除任务，避免已落地图片在队列中滞留 24 小时
    const productImageUrls = collectProductImageUrls(sanitized.images);
    if (productImageUrls.length > 0 && prisma.mediaDeletionTask?.deleteMany) {
      await prisma.mediaDeletionTask
        .deleteMany({ where: { objectKey: { in: productImageUrls } } })
        .catch((error) => apiConsole.warn("[Products] 清理待删除图片任务失败:", error));
    }

    // 重新验证前台页面缓存 & 管理后台统计缓存
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    if (product.published) {
      revalidatePath(`/products/${product.slug}`);
      pushSearchEngines(["/products", `/products/${product.slug}`]);
    }

    // 记录审计日志
    createAuditLog({
      action: "create_product",
      targetType: "product",
      targetId: product.id,
      detail: { name: product.name, slug: product.slug, price: Number(product.price) },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    scheduleAdvisorProductSync("save");

    return NextResponse.json({
      success: true,
      data: {
        ...product,
        price: Number(product.price),
      },
    });
  } catch (error) {
    apiConsole.error("创建产品失败:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建产品失败" } },
      { status: 500 }
    );
  }
}
