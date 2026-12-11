import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { enqueueMediaDeletions } from "@/lib/media-deletion";
import { isArticleMediaReferencedByRevision } from "@/lib/article-media-assets";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

// DELETE /api/admin/media/[id] - 删除未被引用的媒体资产
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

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
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const asset = await prisma.articleMediaAsset.findUnique({
      where: { id },
      select: {
        id: true,
        url: true,
        filename: true,
        derivedUrls: true,
        _count: { select: { usages: true } },
      },
    });
    if (!asset) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "媒体文件不存在" } },
        { status: 404 }
      );
    }
    if (asset._count.usages > 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "MEDIA_IN_USE",
            message: `该图片仍被 ${asset._count.usages} 处引用，请先在文章中移除`,
          },
        },
        { status: 409 }
      );
    }
    if (await isArticleMediaReferencedByRevision(asset.url)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "MEDIA_IN_REVISION",
            message: "该图片仍被历史版本引用，不能删除",
          },
        },
        { status: 409 }
      );
    }

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.articleMediaAsset.findFirst({
        where: { id, usages: { none: {} } },
        select: { id: true },
      });
      if (!claimed) {
        throw new Error("MEDIA_IN_USE");
      }
      await enqueueMediaDeletions(tx, [asset.url, ...asset.derivedUrls]);
      await tx.articleMediaAsset.delete({ where: { id } });
    });

    createAuditLog({
      action: "delete_article_media",
      targetType: "article_media",
      targetId: asset.id,
      detail: { url: asset.url, filename: asset.filename },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({ success: true, data: { message: "媒体文件已删除" } });
  } catch (error) {
    if (error instanceof Error && error.message === "MEDIA_IN_USE") {
      return NextResponse.json(
        { success: false, error: { code: "MEDIA_IN_USE", message: "该图片已被文章引用" } },
        { status: 409 }
      );
    }
    apiConsole.error("删除品牌动态媒体失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除媒体失败" } },
      { status: 500 }
    );
  }
}
