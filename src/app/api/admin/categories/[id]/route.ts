import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLog, createAuditLogTx } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { pushSearchEngines } from "@/lib/search-push";
import { JOURNAL_TAG, LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { scheduleAdvisorProductSync } from "@/lib/advisor-product-sync";
import { parseAdminJsonBody } from "@/lib/request-body";

// 分类更新 Schema
const CategoryUpdateSchema = z.object({
  name: z.string().min(1, "名称不能为空").max(50, "名称不能超过50个字符").optional(),
  nameEn: z.string().min(1, "英文名称不能为空").max(50, "英文名称不能超过50个字符").optional(),
  slug: z
    .string()
    .min(1, "URL别名不能为空")
    .max(50, "URL别名不能超过50个字符")
    .regex(/^[a-z0-9-]+$/, "URL别名只能包含小写字母、数字和连字符")
    .optional(),
  description: z.string().max(500, "描述不能超过500个字符").optional().nullable(),
  icon: z.string().optional().nullable(),
  order: z.number().int().min(0).optional(),
  visible: z.boolean().optional(), // 是否在前台展示
});

// GET /api/admin/categories/[id] - 获取分类详情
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

    if (!hasAdminPermission(admin, "categories:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：分类查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const category = await prisma.category.findUnique({
      where: { id },
      include: {
        _count: {
          select: { products: true },
        },
      },
    });

    if (!category) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "分类不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        ...category,
        productCount: category._count.products,
      },
    });
  } catch (error) {
    apiConsole.error("获取分类详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取分类详情失败" } },
      { status: 500 }
    );
  }
}

// PUT /api/admin/categories/[id] - 更新分类
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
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

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    // 分类编辑属于后台内容变更：要求 step-up（TOTP 二次验证，同会话短时复用）
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const parsed = CategoryUpdateSchema.safeParse(body);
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

    // 检查分类是否存在
    const existing = await prisma.category.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "分类不存在" } },
        { status: 404 }
      );
    }

    // 检查 slug 是否重复（排除自身）
    if (validated.slug) {
      const existingSlug = await prisma.category.findFirst({
        where: { slug: validated.slug, id: { not: id } },
      });
      if (existingSlug) {
        return NextResponse.json(
          { success: false, error: { code: "DUPLICATE_SLUG", message: "URL别名已存在" } },
          { status: 400 }
        );
      }
    }

    const category = await prisma.category.update({
      where: { id },
      data: validated,
    });

    createAuditLog({
      action: "update_category",
      targetType: "category",
      targetId: id,
      detail: validated,
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    revalidatePath("/products");
    // 分类可见性会影响其下所有商品详情、指南页与 sitemap：
    // 关闭分类后必须让这些页面立即失效，而不是等 ISR 自然过期。
    revalidatePath("/products/[slug]", "page");
    revalidatePath("/guide");
    revalidatePath("/sitemap.xml");
    pushSearchEngines(["/products"]);

    scheduleAdvisorProductSync("save");

    return NextResponse.json({
      success: true,
      data: category,
    });
  } catch (error) {
    apiConsole.error("更新分类失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新分类失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/categories/[id] - 删除分类
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "categories:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：分类删除" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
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

    // 使用事务原子性检查、删除并写入强审计
    try {
      await prisma.$transaction(async (tx) => {
        const existing = await tx.category.findUnique({
          where: { id },
          include: {
            _count: {
              select: { products: true },
            },
          },
        });

        if (!existing) {
          throw new Error("CATEGORY_NOT_FOUND");
        }

        if (existing._count.products > 0) {
          throw new Error(`HAS_PRODUCTS:${existing._count.products}`);
        }

        await tx.category.delete({ where: { id } });
        await createAuditLogTx(tx, {
          action: "delete_category",
          targetType: "category",
          targetId: id,
          targetLabel: existing.name,
          detail: { name: existing.name, slug: existing.slug, reason },
          reason,
          ...adminAuditContext(admin, request, { authMethod: "step_up" }),
        });
      });
    } catch (error: unknown) {
      if (error instanceof Error) {
        if (error.message === "CATEGORY_NOT_FOUND") {
          return NextResponse.json(
            { success: false, error: { code: "NOT_FOUND", message: "分类不存在" } },
            { status: 404 }
          );
        }
        if (error.message.startsWith("HAS_PRODUCTS:")) {
          const count = error.message.split(":")[1];
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "HAS_PRODUCTS",
                message: `该分类下有 ${count} 个产品，无法删除`,
              },
            },
            { status: 400 }
          );
        }
      }
      throw error;
    }

    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });
    revalidateTag(JOURNAL_TAG, { expire: 0 });
    revalidatePath("/products");
    revalidatePath("/products/[slug]", "page");
    revalidatePath("/guide");
    revalidatePath("/sitemap.xml");
    pushSearchEngines(["/products"]);

    return NextResponse.json({
      success: true,
      data: { message: "分类已删除" },
    });
  } catch (error) {
    apiConsole.error("删除分类失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除分类失败" } },
      { status: 500 }
    );
  }
}
