import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { enqueueMediaDeletions } from "@/lib/media-deletion";

// DELETE /api/upload/[...path] - 删除产品上传目录中未被引用的媒体文件
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

const ALLOWED_DELETE_PREFIXES = ["/uploads/products/", "/uploads/images/"];

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    // 验证认证
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "products:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无媒体删除权限" } },
        { status: 403 }
      );
    }
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-upload-delete", admin.id);
    if (rateLimitResponse) return rateLimitResponse;
    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const { path } = await params;
    // 防止路径遍历，并限定在可管理的产品上传目录
    if (
      !path.length ||
      path.some((part) => !part || part === "." || part === ".." || part.includes("\\"))
    ) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PATH", message: "非法文件路径" } },
        { status: 400 }
      );
    }
    const filePath = `/uploads/${path.join("/")}`;
    if (!ALLOWED_DELETE_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PATH", message: "不允许删除该目录文件" } },
        { status: 400 }
      );
    }

    const imageRecord = await prisma.image.findFirst({
      where: { url: filePath },
      select: { id: true, productId: true, derivedUrls: true },
    });
    if (imageRecord?.productId) {
      return NextResponse.json(
        { success: false, error: { code: "MEDIA_IN_USE", message: "图片仍被产品引用，不能删除" } },
        { status: 409 }
      );
    }
    const [articleAsset, articleUsage] = await Promise.all([
      prisma.articleMediaAsset.findFirst({
        where: {
          OR: [
            { url: filePath },
            { derivedUrls: { has: filePath } },
            ...(imageRecord?.derivedUrls?.length
              ? [{ url: { in: imageRecord.derivedUrls } }]
              : []),
          ],
        },
        select: { id: true },
      }),
      prisma.articleMediaUsage.findFirst({
        where: { asset: { OR: [{ url: filePath }, { derivedUrls: { has: filePath } }] } },
        select: { assetId: true },
      }),
    ]);
    if (articleAsset || articleUsage) {
      return NextResponse.json(
        { success: false, error: { code: "MEDIA_IN_USE", message: "图片仍被文章引用，不能删除" } },
        { status: 409 }
      );
    }

    const auditId = await beginAuditLog({
      action: "delete_uploaded_media",
      targetType: "product",
      targetId: imageRecord?.id ?? filePath,
      targetLabel: filePath,
      detail: { url: filePath, hasRecord: Boolean(imageRecord) },
      ...adminAuditContext(admin, request, { authMethod: "step_up" }),
    });
    if (!auditId) {
      return NextResponse.json(
        { success: false, error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝删除" } },
        { status: 503 }
      );
    }

    await prisma.$transaction(async (tx) => {
      if (imageRecord) {
        await tx.image.delete({ where: { id: imageRecord.id } });
      }
      await enqueueMediaDeletions(tx, [
        filePath,
        ...(imageRecord?.derivedUrls?.filter((url) =>
          ALLOWED_DELETE_PREFIXES.some((prefix) => url.startsWith(prefix))
        ) ?? []),
      ]);
    });

    await finishAuditLog(auditId, "SUCCESS", {
      url: filePath,
      hasRecord: Boolean(imageRecord),
    });

    return NextResponse.json({
      success: true,
      data: {
        message: "已加入删除队列",
        deletedFile: true,
        deletedRecord: Boolean(imageRecord),
      },
    });
  } catch (error) {
    apiConsole.error("删除失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "DELETE_ERROR", message: "删除失败" } },
      { status: 500 }
    );
  }
}
