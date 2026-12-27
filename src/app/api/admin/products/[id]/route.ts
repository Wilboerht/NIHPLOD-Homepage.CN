import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { toGeoFaqsJson } from "@/lib/prisma-json";
import { z } from "zod";
import { ProductSchema } from "@/schemas/product";
import { sanitizeHtml } from "@/lib/html-sanitize";
import { enqueueMediaDeletions } from "@/lib/media-deletion";

import { createAuditLog, createAuditLogTx } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { apiConsole } from "@/lib/logger";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { normalizePurchaseLink } from "@/lib/purchase-platforms";
import { pushSearchEngines } from "@/lib/search-push";
import { JOURNAL_TAG, LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { scheduleAdvisorProductSync } from "@/lib/advisor-product-sync";
import {
  PRODUCT_IMAGE_MEDIA_DELETION_DELAY_MS,
  collectProductImageUrls,
  filterDeletableProductImageUrls,
  findReusedProductImageUrl,
  isManagedProductImageUrl,
} from "@/lib/product-media";
import { parseAdminJsonBody } from "@/lib/request-body";

// PATCH 产品状态/排序 Schema（严格模式，只允许白名单字段）
const patchProductSchema = z
  .object({
    published: z.boolean().optional(),
    order: z.number().int().min(0).optional(),
    advisorAiEnabled: z.boolean().optional(),
  })
  .strict();

// GET /api/admin/products/[id] - 获取产品详情
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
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

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        images: { orderBy: { order: "asc" } },
        purchaseLinks: { orderBy: { order: "asc" } },
      },
    });

    if (!product) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "产品不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        ...product,
        price: Number(product.price),
        advisorAiEffective:
          product.published && product.category.visible && product.advisorAiEnabled,
      },
    });
  } catch (error) {
    apiConsole.error("获取产品详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取产品详情失败" } },
      { status: 500 }
    );
  }
}

// PATCH /api/admin/products/[id] - 更新产品部分字段
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    if (!hasAdminPermission(admin, "products:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品编辑" } },
        { status: 403 }
      );
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;

    const parsed = patchProductSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: parsed.error.issues },
        },
        { status: 400 }
      );
    }
    const validated = parsed.data;

    // 检查产品是否存在
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "产品不存在" } },
        { status: 404 }
      );
    }

    const updateData: Record<string, unknown> = {};
    if (validated.published !== undefined) updateData.published = validated.published;
    if (validated.order !== undefined) updateData.order = validated.order;
    if (validated.advisorAiEnabled !== undefined) {
      updateData.advisorAiEnabled = validated.advisorAiEnabled;
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "无有效更新字段" } },
        { status: 400 }
      );
    }

    const product = await prisma.product.update({
      where: { id },
      data: updateData,
    });

    // 下架/草稿期间保留旧 slug 重定向：前台解析时已要求目标产品已发布，
    // 提前删除会导致重新发布后永久丢失旧 URL。

    // 刷新前台缓存；发布/排序变化时主动推送搜索引擎
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    invalidateAdminStats();
    if (product.published) {
      revalidatePath(`/products/${product.slug}`);
      if (validated.published !== undefined || validated.order !== undefined) {
        pushSearchEngines(["/products", `/products/${product.slug}`]);
      }
    } else {
      // 下架后同步刷新旧详情页，避免缓存继续展示已下架产品
      revalidatePath(`/products/${product.slug}`);
    }

    // 排序不影响测肤子站；上下架或 AI 开关变化需要推送
    if (validated.published !== undefined || validated.advisorAiEnabled !== undefined) {
      scheduleAdvisorProductSync("save");
    }

    // 记录审计日志
    await createAuditLog({
      action: "update_product",
      targetType: "product",
      targetId: id,
      detail: { fields: Object.keys(updateData), values: updateData },
      adminId: admin.id,
      request,
    });

    return NextResponse.json({
      success: true,
      data: {
        ...product,
        price: Number(product.price),
      },
    });
  } catch (error) {
    apiConsole.error("更新产品失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新产品失败" } },
      { status: 500 }
    );
  }
}

// PUT /api/admin/products/[id] - 完整更新产品
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    if (!hasAdminPermission(admin, "products:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品编辑" } },
        { status: 403 }
      );
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    const validated = ProductSchema.parse(body);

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

    // 检查产品是否存在
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "产品不存在" } },
        { status: 404 }
      );
    }

    if (!validated.expectedUpdatedAt) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "STALE_PRODUCT", message: "缺少产品版本信息，请刷新页面后重试" },
        },
        { status: 409 }
      );
    }
    if (existing.updatedAt.toISOString() !== new Date(validated.expectedUpdatedAt).toISOString()) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "STALE_PRODUCT", message: "产品已被其他管理员修改，请刷新后重试" },
        },
        { status: 409 }
      );
    }

    // 检查 slug 是否重复（排除自身）
    const existingSlug = await prisma.product.findFirst({
      where: { slug: validated.slug, id: { not: id } },
    });
    if (existingSlug) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "URL别名已存在" } },
        { status: 400 }
      );
    }
    if (validated.slug !== existing.slug) {
      const redirectConflict = await prisma.productSlugRedirect.findUnique({
        where: { oldSlug: validated.slug },
        select: { productId: true },
      });
      if (redirectConflict && redirectConflict.productId !== id) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "SLUG_REDIRECT_CONFLICT",
              message: "URL别名已被其他产品的历史重定向占用，请更换",
            },
          },
          { status: 409 }
        );
      }
    }

    // 获取现有图片 ID
    const existingImages = await prisma.image.findMany({
      where: { productId: id },
      select: { id: true, url: true, derivedUrls: true },
    });
    const existingImageIds = existingImages.map((i) => i.id);
    const newImageIds = validated.images.filter((i) => i.id).map((i) => i.id);

    // 图片 URL 归属校验：新引入的 URL 必须是产品上传目录/自有 OSS，
    // 且不能被其他产品占用；历史遗留 URL（本产品已存在）保持兼容。
    const existingImageUrlSet = new Set(
      existingImages.flatMap((image) => [image.url, ...image.derivedUrls])
    );
    const requestedImageUrls = collectProductImageUrls(sanitized.images);
    const introducedImageUrls = requestedImageUrls.filter((url) => !existingImageUrlSet.has(url));
    const invalidImageUrl = introducedImageUrls.find((url) => !isManagedProductImageUrl(url));
    if (invalidImageUrl) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_IMAGE_URL", message: "产品图片地址不合法，请重新上传" },
        },
        { status: 400 }
      );
    }
    const reusedImageUrl = await findReusedProductImageUrl(introducedImageUrls, id);
    if (reusedImageUrl) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "IMAGE_URL_IN_USE", message: "该图片已被其他产品使用，请重新上传" },
        },
        { status: 409 }
      );
    }

    // 删除不再使用的图片
    const imagesToDelete = existingImageIds.filter((imgId) => !newImageIds.includes(imgId));

    // 获取现有购买链接 ID
    const existingLinks = await prisma.purchaseLink.findMany({
      where: { productId: id },
      select: { id: true },
    });
    const existingLinkIds = existingLinks.map((l) => l.id);
    const newLinkIds = (sanitized.purchaseLinks || []).filter((l) => l.id).map((l) => l.id!);

    // 删除不再使用的购买链接
    const linksToDelete = existingLinkIds.filter((linkId) => !newLinkIds.includes(linkId));

    const slugChanged = existing.slug !== validated.slug;

    // 更新产品
    await prisma.$transaction(async (tx) => {
      // 删除不再使用的图片
      if (imagesToDelete.length > 0) {
        const removedImages = existingImages.filter((image) => imagesToDelete.includes(image.id));
        await enqueueMediaDeletions(
          tx,
          filterDeletableProductImageUrls(
            removedImages.flatMap((image) => [image.url, ...image.derivedUrls])
          ),
          { delayMs: PRODUCT_IMAGE_MEDIA_DELETION_DELAY_MS }
        );
        await tx.image.deleteMany({
          where: { id: { in: imagesToDelete } },
        });
      }

      // 删除不再使用的购买链接
      if (linksToDelete.length > 0) {
        await tx.purchaseLink.deleteMany({
          where: { id: { in: linksToDelete } },
        });
      }

      // 事务内用 updatedAt 做原子版本 CAS，防止两个并发保存都通过事务外预检后互相覆盖
      const updated = await tx.product.updateMany({
        where: { id, updatedAt: existing.updatedAt },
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
        },
      });
      if (updated.count === 0) {
        throw new Error("STALE_PRODUCT");
      }

      // slug 变更：记录旧 slug，后续以 308 永久重定向到当前产品页
      if (slugChanged) {
        await tx.productSlugRedirect.upsert({
          where: { oldSlug: existing.slug },
          create: { oldSlug: existing.slug, productId: id },
          update: { productId: id },
        });
        // 改回本产品历史 slug 时，当前 slug 不再需要重定向到自身
        await tx.productSlugRedirect.deleteMany({
          where: { oldSlug: validated.slug, productId: id },
        });
      }

      // 下架/草稿期间保留旧 slug 重定向：前台解析时已要求目标产品 published，
      // 不会重定向到有效页面；提前删除会导致草稿期改名后重新发布永久丢失旧 URL。

      // 保存后仍在使用的图片：取消可能存在的待删除任务，避免异步任务误删
      // 仍被当前产品引用的对象（陈旧表单/并发删除后重新保存的场景）。
      if (requestedImageUrls.length > 0) {
        await tx.mediaDeletionTask?.deleteMany({
          where: { objectKey: { in: requestedImageUrls } },
        });
      }

      // 处理图片：更新已有 + 创建新的
      for (const img of sanitized.images) {
        if (img.id && existingImageIds.includes(img.id)) {
          // 更新已有图片
          await tx.image.update({
            where: { id: img.id },
            data: {
              url: img.url,
              derivedUrls: img.derivedUrls ?? [],
              alt: img.alt,
              order: img.order,
            },
          });
        } else {
          // 创建新图片
          await tx.image.create({
            data: {
              url: img.url,
              derivedUrls: img.derivedUrls ?? [],
              alt: img.alt,
              order: img.order,
              productId: id,
            },
          });
        }
      }

      // 处理购买链接：更新已有 + 创建新的
      for (const link of sanitized.purchaseLinks || []) {
        if (link.id && existingLinkIds.includes(link.id)) {
          // 更新已有链接
          await tx.purchaseLink.update({
            where: { id: link.id },
            data: {
              platform: link.platform,
              platformKey: link.platformKey,
              url: link.url,
              miniProgramShortLink: link.miniProgramShortLink,
              miniProgramPath: link.miniProgramPath,
              order: link.order,
            },
          });
        } else {
          // 创建新链接
          await tx.purchaseLink.create({
            data: {
              platform: link.platform,
              platformKey: link.platformKey,
              url: link.url,
              miniProgramShortLink: link.miniProgramShortLink,
              miniProgramPath: link.miniProgramPath,
              order: link.order,
              productId: id,
            },
          });
        }
      }
    });

    // 获取更新后的完整产品
    const fullProduct = await prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        images: { orderBy: { order: "asc" } },
        purchaseLinks: { orderBy: { order: "asc" } },
      },
    });

    // 重新验证前台页面缓存；已发布产品同步推送搜索引擎
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    invalidateAdminStats();
    if (fullProduct?.slug) {
      revalidatePath(`/products/${fullProduct.slug}`);
    }
    // slug 变更后旧路径也应立即失效，避免旧页面继续以缓存形式存在
    if (existing.slug && existing.slug !== fullProduct?.slug) {
      revalidatePath(`/products/${existing.slug}`);
    }
    if (fullProduct?.published) {
      pushSearchEngines(["/products", `/products/${fullProduct.slug}`]);
    }

    scheduleAdvisorProductSync("save");

    // 记录审计日志
    createAuditLog({
      action: "update_product",
      targetType: "product",
      targetId: id,
      detail: { name: validated.name, slug: validated.slug, price: validated.price },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        ...fullProduct,
        price: Number(fullProduct?.price),
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "STALE_PRODUCT") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "STALE_PRODUCT", message: "产品已被其他管理员修改，请刷新后重试" },
        },
        { status: 409 }
      );
    }
    apiConsole.error("更新产品失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新产品失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/products/[id] - 删除产品
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "products:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品删除" } },
        { status: 403 }
      );
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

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

    // 检查产品是否存在
    const existing = await prisma.product.findUnique({
      where: { id },
      include: { images: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "产品不存在" } },
        { status: 404 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await enqueueMediaDeletions(
        tx,
        filterDeletableProductImageUrls(
          existing.images.flatMap((image) => [image.url, ...image.derivedUrls])
        ),
        { delayMs: PRODUCT_IMAGE_MEDIA_DELETION_DELAY_MS }
      );
      await tx.product.delete({ where: { id } });
      await createAuditLogTx(tx, {
        action: "delete_product",
        targetType: "product",
        targetId: id,
        targetLabel: existing.name,
        detail: { name: existing.name, slug: existing.slug, reason },
        reason,
        ...adminAuditContext(admin, request, { authMethod: "step_up" }),
      });
    });

    // 重新验证前台页面缓存 & 管理后台统计缓存
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    revalidatePath(`/products/${existing.slug}`);
    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    // 已删除的 URL 不再推送，仅刷新并推送列表页
    pushSearchEngines(["/products"]);

    scheduleAdvisorProductSync("save");

    return NextResponse.json({
      success: true,
      data: { message: "产品已删除" },
    });
  } catch (error) {
    apiConsole.error("删除产品失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除产品失败" } },
      { status: 500 }
    );
  }
}
