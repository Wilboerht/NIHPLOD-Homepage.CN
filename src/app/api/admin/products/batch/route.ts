import { NextRequest, NextResponse } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { createAuditLogTx } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { enqueueMediaDeletions } from "@/lib/media-deletion";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { pushSearchEngines } from "@/lib/search-push";
import { LLMS_DOCS_TAG, PRODUCTS_TAG } from "@/lib/cache-tags";
import { scheduleAdvisorProductSync } from "@/lib/advisor-product-sync";
import {
  PRODUCT_IMAGE_MEDIA_DELETION_DELAY_MS,
  filterDeletableProductImageUrls,
} from "@/lib/product-media";
import { cuidSchema } from "@/lib/validation";
import { parseAdminJsonBody } from "@/lib/request-body";

// 批量操作 Schema
const BatchActionSchema = z.object({
  ids: z.array(cuidSchema).min(1, "请选择至少一个产品").max(100, "一次最多操作 100 个产品"),
  action: z.enum(["publish", "unpublish", "delete", "enable-advisor-ai", "disable-advisor-ai"]),
  reason: z.string().trim().max(200).optional(),
});

// POST /api/admin/products/batch - 批量操作产品
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    // 验证认证
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    if (!validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    // 解析请求体
    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const parsed = BatchActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: parsed.error.issues },
        },
        { status: 400 }
      );
    }
    const { ids, action } = parsed.data;
    if (action === "delete" && (parsed.data.reason?.length ?? 0) < 2) {
      return NextResponse.json(
        { success: false, error: { code: "REASON_REQUIRED", message: "请填写批量删除原因" } },
        { status: 400 }
      );
    }

    // 批量删除为高危操作：需要 products:batch-delete 权限（默认仅 owner）
    if (action === "delete" && !hasAdminPermission(admin, "products:batch-delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品批量删除" } },
        { status: 403 }
      );
    }
    // 批量发布/下架：需要产品编辑权限
    if (action !== "delete" && !hasAdminPermission(admin, "products:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：产品编辑" } },
        { status: 403 }
      );
    }
    // 仅批量删除要求 step-up；批量发布/下架属于可逆的日常运营操作，登录 TOTP 已足够。
    if (action === "delete") {
      const stepUpResponse = await requireAdminStepUp(request, admin);
      if (stepUpResponse) return stepUpResponse;
    }

    // 操作前记录受影响产品的 slug，用于精确刷新前台页面缓存
    const affectedProducts = await prisma.product.findMany({
      where: { id: { in: ids } },
      select: { slug: true },
    });

    const actionMessages = {
      publish: "发布",
      unpublish: "取消发布",
      delete: "删除",
      "enable-advisor-ai": "开放给护肤顾问 AI",
      "disable-advisor-ai": "关闭护肤顾问 AI",
    } as const;
    const reason = parsed.data.reason?.trim() || `批量${actionMessages[action]}产品`;

    let result: { count: number };
    try {
      result = await prisma.$transaction(async (tx) => {
        let mutation: { count: number };
        switch (action) {
          case "publish":
            mutation = await tx.product.updateMany({
              where: { id: { in: ids } },
              data: { published: true },
            });
            break;
          case "unpublish":
            mutation = await tx.product.updateMany({
              where: { id: { in: ids } },
              data: { published: false },
            });
            break;
          case "enable-advisor-ai":
            mutation = await tx.product.updateMany({
              where: { id: { in: ids } },
              data: { advisorAiEnabled: true },
            });
            break;
          case "disable-advisor-ai":
            mutation = await tx.product.updateMany({
              where: { id: { in: ids } },
              data: { advisorAiEnabled: false },
            });
            break;
          case "delete": {
            const images = await tx.image.findMany({
              where: { productId: { in: ids } },
              select: { url: true, derivedUrls: true },
            });
            await enqueueMediaDeletions(
              tx,
              filterDeletableProductImageUrls(
                images.flatMap((image) => [image.url, ...image.derivedUrls])
              ),
              { delayMs: PRODUCT_IMAGE_MEDIA_DELETION_DELAY_MS }
            );
            mutation = await tx.product.deleteMany({ where: { id: { in: ids } } });
            break;
          }
          default:
            throw new Error("INVALID_ACTION");
        }
        await createAuditLogTx(tx, {
          action: "batch_product",
          targetType: "product",
          targetId: "batch",
          targetLabel: `批量${actionMessages[action]}产品`,
          detail: { action, ids, affected: mutation.count, reason },
          reason,
          ...adminAuditContext(admin, request, {
            authMethod: action === "delete" ? "step_up" : "session",
          }),
        });
        return mutation;
      });
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_ACTION") {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_ACTION", message: "无效的操作类型" } },
          { status: 400 }
        );
      }
      throw error;
    }

    // 刷新前台缓存；批量发布时主动推送搜索引擎
    revalidatePath("/products");
    revalidatePath("/sitemap.xml");
    for (const p of affectedProducts) {
      revalidatePath(`/products/${p.slug}`);
    }
    pushSearchEngines(
      action === "publish"
        ? ["/products", ...affectedProducts.map((p) => `/products/${p.slug}`)]
        : ["/products"]
    );
    invalidateAdminStats();
    revalidateTag(LLMS_DOCS_TAG, { expire: 0 });
    revalidateTag(PRODUCTS_TAG, { expire: 0 });

    scheduleAdvisorProductSync("save");

    return NextResponse.json({
      success: true,
      data: {
        affected: result.count,
        message: `成功${actionMessages[action]} ${result.count} 个产品`,
      },
    });
  } catch (error) {
    apiConsole.error("批量操作失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "批量操作失败" } },
      { status: 500 }
    );
  }
}
