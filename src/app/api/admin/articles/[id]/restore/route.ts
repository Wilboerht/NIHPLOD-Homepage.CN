import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { createAuditLog } from "@/lib/audit";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { restoreArticleFromRecycleBin } from "@/lib/article-deletion";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

// POST /api/admin/articles/[id]/restore - 从回收站恢复
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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

    const result = await restoreArticleFromRecycleBin(id);
    if (!result) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "文章不存在" } },
        { status: 404 }
      );
    }

    createAuditLog({
      action: "update_article",
      targetType: "article",
      targetId: id,
      detail: { title: result.title, slug: result.slug, restoredFromRecycleBin: true },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({ success: true, data: { message: "文章已恢复为草稿" } });
  } catch (error) {
    apiConsole.error("恢复品牌动态文章失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "恢复文章失败" } },
      { status: 500 }
    );
  }
}
