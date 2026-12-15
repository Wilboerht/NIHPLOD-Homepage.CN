import { NextRequest, NextResponse } from "next/server";
import { readJsonBodyCappedOrNull } from "@/lib/request-body";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { ArticleRestoreError, restoreArticleRevision } from "@/lib/article-restore";

export const dynamic = "force-dynamic";

const RestoreSchema = z.object({ revisionId: z.string().trim().min(1) });

// GET /api/admin/articles/[id]/revisions - 版本历史
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const url = new URL(request.url);
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(
      50,
      Math.max(1, parseInt(url.searchParams.get("pageSize") ?? "20", 10) || 20)
    );

    const [total, items] = await Promise.all([
      prisma.articleRevision.count({ where: { articleId: id } }),
      prisma.articleRevision.findMany({
        where: { articleId: id },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          reason: true,
          title: true,
          slug: true,
          published: true,
          publishedAt: true,
          editorName: true,
          createdAt: true,
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: items.map((item) => ({
          ...item,
          publishedAt: item.publishedAt?.toISOString() ?? null,
          createdAt: item.createdAt.toISOString(),
        })),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      },
    });
  } catch (error) {
    apiConsole.error("获取文章版本历史失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取版本历史失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/articles/[id]/revisions - 恢复指定版本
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

    const body = RestoreSchema.safeParse(await readJsonBodyCappedOrNull(request));
    if (!body.success || !validateCUID(body.data.revisionId)) {
      return NextResponse.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "版本参数错误" } },
        { status: 400 }
      );
    }

    const result = await restoreArticleRevision({
      articleId: id,
      revisionId: body.data.revisionId,
      editorId: admin.id,
      editorName: admin.name,
    });

    createAuditLog({
      action: "update_article",
      targetType: "article",
      targetId: id,
      detail: {
        title: result.title,
        slug: result.slug,
        revisionRestore: true,
        revisionId: body.data.revisionId,
        visibleNow: result.visibleNow,
      },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        message: result.visibleNow ? "版本已恢复并重新发布" : "版本已恢复",
        ...result,
      },
    });
  } catch (error) {
    if (error instanceof ArticleRestoreError) {
      return NextResponse.json(
        { success: false, error: { code: error.code, message: error.message } },
        { status: error.status }
      );
    }
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "DUPLICATE_SLUG", message: "该版本使用的 URL 已被占用" } },
        { status: 409 }
      );
    }
    apiConsole.error("恢复文章版本失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "恢复版本失败" } },
      { status: 500 }
    );
  }
}
