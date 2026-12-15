import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import { prisma } from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { CategorySchema } from "@/schemas/product";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { createAuditLog } from "@/lib/audit";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { pushSearchEngines } from "@/lib/search-push";
import { JOURNAL_TAG, LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { parseAdminJsonBody } from "@/lib/request-body";

// GET /api/admin/categories - 获取分类列表
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "categories:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：分类查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const categories = await prisma.category.findMany({
      orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      include: {
        _count: {
          select: { products: true },
        },
      },
    });

    return NextResponse.json({
      success: true,
      data: categories.map((cat) => ({
        id: cat.id,
        name: cat.name,
        nameEn: cat.nameEn,
        slug: cat.slug,
        description: cat.description,
        icon: cat.icon,
        order: cat.order,
        visible: cat.visible,
        productCount: cat._count.products,
        createdAt: cat.createdAt.toISOString(),
        updatedAt: cat.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    apiConsole.error("获取分类列表失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取分类列表失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/categories - 创建分类
export async function POST(request: NextRequest) {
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

    if (!hasAdminPermission(admin, "categories:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：分类编辑" } },
        { status: 403 }
      );
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const validated = CategorySchema.parse(body);

    // 检查 slug 是否重复
    const existingSlug = await prisma.category.findUnique({
      where: { slug: validated.slug },
    });
    if (existingSlug) {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "URL别名已存在" } },
        { status: 400 }
      );
    }

    // 只有未提供 order 时才追加到末尾；显式 order=0 必须保留为 0（排到最前）
    let order = validated.order;
    if (order === undefined) {
      const maxOrder = await prisma.category.aggregate({
        _max: { order: true },
      });
      order = (maxOrder._max.order ?? -1) + 1;
    }

    const category = await prisma.category.create({
      data: {
        name: validated.name,
        nameEn: validated.nameEn,
        slug: validated.slug,
        description: validated.description ?? null,
        icon: validated.icon ?? null,
        order,
        visible: validated.visible,
      },
    });

    await createAuditLog({
      action: "create_category",
      targetType: "category",
      targetId: category.id,
      detail: { name: category.name, slug: category.slug },
      adminId: admin.id,
      request,
    });

    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    revalidatePath("/guide");
    pushSearchEngines(["/products"]);

    return NextResponse.json({
      success: true,
      data: category,
    });
  } catch (error) {
    apiConsole.error("创建分类失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建分类失败" } },
      { status: 500 }
    );
  }
}
