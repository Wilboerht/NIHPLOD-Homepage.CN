import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import { LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { cuidSchema } from "@/lib/validation";
import { parseAdminJsonBody } from "@/lib/request-body";

// 排序更新 Schema
const OrderUpdateSchema = z.object({
  items: z
    .array(
      z.object({
        id: cuidSchema,
        order: z.number().int().min(0),
      })
    )
    .min(1, "请提供至少一个分类")
    .max(200, "一次最多更新 200 个分类"),
});

// PUT /api/admin/categories/order - 更新分类排序
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest) {
  try {
    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "categories:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：分类排序" } },
        { status: 403 }
      );
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const parsed = OrderUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: parsed.error.issues },
        },
        { status: 400 }
      );
    }
    const { items } = parsed.data;

    // 批量更新排序
    await prisma.$transaction(
      items.map((item) =>
        prisma.category.update({
          where: { id: item.id },
          data: { order: item.order },
        })
      )
    );

    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    revalidatePath("/guide");
    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });

    await createAuditLog({
      action: "reorder_categories",
      targetType: "category",
      targetId: "batch",
      detail: { count: items.length, ids: items.map((i) => i.id) },
      adminId: admin.id,
      request,
    });

    return NextResponse.json({
      success: true,
      data: {
        updated: items.length,
        message: `成功更新 ${items.length} 个分类的排序`,
      },
    });
  } catch (error) {
    apiConsole.error("更新排序失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新排序失败" } },
      { status: 500 }
    );
  }
}
