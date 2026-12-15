import { NextRequest, NextResponse } from "next/server";
import { parseAdminJsonBody } from "@/lib/request-body";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import { sanitizeHtml } from "@/lib/html-sanitize";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { pushSearchEngines } from "@/lib/search-push";

// 职位类型
const JOB_TYPES = ["fulltime", "parttime", "intern"] as const;

// 创建职位 Schema
const CreateJobSchema = z.object({
  title: z.string().min(1, "请输入职位名称").max(100),
  titleEn: z.string().max(100).optional().nullable(),
  location: z.string().min(1, "请输入工作地点").max(100),
  type: z.enum(JOB_TYPES, { message: "请选择职位类型" }),
  description: z.string().min(1, "请输入职责描述").max(10000, "职责描述不能超过10000个字符"),
  requirements: z.string().min(1, "请输入任职要求").max(10000, "任职要求不能超过10000个字符"),
  salary: z.string().max(50).optional(),
  longitude: z.number().optional().nullable(),
  latitude: z.number().optional().nullable(),
  published: z.boolean().optional(),
  // 排序（可选；未提供时自动取当前最大值 +1）
  order: z.number().int().min(0).optional(),
});

// GET /api/admin/jobs - 获取职位列表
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

    if (!hasAdminPermission(admin, "jobs:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：职位查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { searchParams } = new URL(request.url);
    // parseInt 可能得到 NaN（Math.max/min 对 NaN 仍返回 NaN），先校验再钳制
    const rawPage = parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage) ? Math.min(Math.max(1, rawPage), 1000) : 1;
    const rawPageSize = parseInt(searchParams.get("pageSize") || "10", 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(Math.max(1, rawPageSize), 100) : 10;
    const status = searchParams.get("status"); // published, draft, all
    const search = searchParams.get("search");

    if (search && search.length > 100) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "搜索关键词过长" } },
        { status: 400 }
      );
    }

    // 构建查询条件
    const where: Record<string, unknown> = {};

    if (status === "published") {
      where.published = true;
    } else if (status === "draft") {
      where.published = false;
    }

    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { titleEn: { contains: search, mode: "insensitive" } },
        { location: { contains: search, mode: "insensitive" } },
      ];
    }

    // 查询总数
    const total = await prisma.job.count({ where });

    // 查询列表（仅在具备 applications:read 时附带申请数，避免泄露招聘进度）
    const canReadApplications = hasAdminPermission(admin, "applications:read");
    const items = await prisma.job.findMany({
      where,
      orderBy: [{ order: "asc" }, { createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      ...(canReadApplications
        ? { include: { _count: { select: { applications: true } } } }
        : {}),
    });

    return NextResponse.json({
      success: true,
      data: {
        items: items.map((item) => ({
          ...item,
          _count: {
            applications:
              canReadApplications && "_count" in item && item._count
                ? (item._count as { applications: number }).applications
                : 0,
          },
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString(),
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      },
    });
  } catch (error) {
    apiConsole.error("获取职位列表失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取职位列表失败" } },
      { status: 500 }
    );
  }
}

// POST /api/admin/jobs - 创建职位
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

    if (!hasAdminPermission(admin, "jobs:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：职位编辑" } },
        { status: 403 }
      );
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const body = bodyResult.data;
    const validated = CreateJobSchema.parse(body);

    // 对 HTML 字段入库前消毒
    const sanitized = {
      ...validated,
      description: sanitizeHtml(validated.description),
      requirements: sanitizeHtml(validated.requirements),
    };

    // 排序：显式传入则采用，否则取当前最大值 +1
    let order = validated.order;
    if (order === undefined) {
      const maxOrder = await prisma.job.aggregate({
        _max: { order: true },
      });
      order = (maxOrder._max.order || 0) + 1;
    }

    // 创建职位
    const job = await prisma.job.create({
      data: {
        ...sanitized,
        salary: sanitized.salary || null,
        // 经度 0 是合法值，仅在 null/undefined 时落库为 null
        longitude: sanitized.longitude ?? null,
        latitude: sanitized.latitude ?? null,
        published: sanitized.published ?? false,
        order,
      },
    });

    // 清除前端缓存并推送搜索引擎
    revalidatePath("/careers");
    invalidateAdminStats();
    pushSearchEngines(["/careers"]);

    // 记录审计日志（非阻塞）
    createAuditLog({
      action: "create_job",
      targetType: "job",
      targetId: job.id,
      detail: { title: job.title, type: job.type, location: job.location },
      adminId: admin.id,
      request,
    }).catch((error) => apiConsole.error("[AuditLog] 审计写入失败:", error));

    return NextResponse.json({
      success: true,
      data: {
        ...job,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    apiConsole.error("创建职位失败:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建职位失败" } },
      { status: 500 }
    );
  }
}
