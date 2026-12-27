import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

// GET /api/admin/media - 品牌动态媒体库
export async function GET(request: NextRequest) {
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

    const url = new URL(request.url);
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(
      60,
      Math.max(1, parseInt(url.searchParams.get("pageSize") ?? "24", 10) || 24)
    );
    const search = (url.searchParams.get("search") ?? "").trim();
    const unusedOnly = url.searchParams.get("unused") === "1";

    const where: Prisma.ArticleMediaAssetWhereInput = {};
    if (unusedOnly) where.usages = { none: {} };
    if (search) {
      where.OR = [
        { url: { contains: search, mode: "insensitive" } },
        { filename: { contains: search, mode: "insensitive" } },
      ];
    }

    const coverCandidates = await prisma.articleCollection.findMany({
      where: { coverImage: { not: null } },
      select: { coverImage: true },
    });
    const coverUrls = Array.from(
      new Set(
        coverCandidates.map((row) => row.coverImage).filter((url): url is string => Boolean(url))
      )
    );
    if (unusedOnly && coverUrls.length > 0) {
      // 任一 URL/derivedUrl 命中专题封面都不算“未使用”
      where.NOT = [{ url: { in: coverUrls } }, { derivedUrls: { hasSome: coverUrls } }];
    }

    const [total, items] = await Promise.all([
      prisma.articleMediaAsset.count({ where }),
      prisma.articleMediaAsset.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          url: true,
          derivedUrls: true,
          filename: true,
          contentType: true,
          sizeBytes: true,
          width: true,
          height: true,
          createdAt: true,
          _count: { select: { usages: true } },
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: items.map((item) => {
          const coverCount = [item.url, ...(item.derivedUrls ?? [])].some((url) =>
            coverUrls.includes(url)
          )
            ? 1
            : 0;
          const { derivedUrls, _count, ...rest } = item;
          void derivedUrls;
          return {
            ...rest,
            createdAt: item.createdAt.toISOString(),
            usageCount: _count.usages + coverCount,
          };
        }),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      },
    });
  } catch (error) {
    apiConsole.error("获取品牌动态媒体库失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取媒体库失败" } },
      { status: 500 }
    );
  }
}
