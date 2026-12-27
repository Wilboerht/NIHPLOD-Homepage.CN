import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import { sanitizeHtml } from "@/lib/html-sanitize";
import { apiConsole } from "@/lib/logger";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { pushSearchEngines } from "@/lib/search-push";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLog, createAuditLogTx } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";

// 职位类型
const JOB_TYPES = ["fulltime", "parttime", "intern"] as const;

// 更新职位 Schema
const UpdateJobSchema = z.object({
  title: z.string().min(1).max(100).optional(),
  titleEn: z.string().max(100).optional().nullable(),
  location: z.string().min(1).max(100).optional(),
  type: z.enum(JOB_TYPES).optional(),
  description: z.string().min(1).max(10000, "职责描述不能超过10000个字符").optional(),
  requirements: z.string().min(1).max(10000, "任职要求不能超过10000个字符").optional(),
  salary: z.string().max(50).optional().nullable(),
  longitude: z.number().optional().nullable(),
  latitude: z.number().optional().nullable(),
  published: z.boolean().optional(),
  order: z.number().int().min(0).optional(),
});

// GET /api/admin/jobs/[id] - 获取职位详情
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

    if (!hasAdminPermission(admin, "jobs:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：职位查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const job = await prisma.job.findUnique({
      where: { id },
    });

    if (!job) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "职位不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        ...job,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    apiConsole.error("获取职位详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取职位详情失败" } },
      { status: 500 }
    );
  }
}

// PATCH /api/admin/jobs/[id] - 更新职位
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const validated = UpdateJobSchema.parse(body);

    // 对 HTML 字段入库前消毒。PATCH 可能只带 published/order：
    // 绝不能对未提供的字段调用 sanitizeHtml(undefined)，否则会把正文清空。
    const sanitized: typeof validated = {
      ...validated,
      ...(validated.description !== undefined
        ? { description: sanitizeHtml(validated.description) }
        : {}),
      ...(validated.requirements !== undefined
        ? { requirements: sanitizeHtml(validated.requirements) }
        : {}),
    };

    // 检查是否存在
    const existing = await prisma.job.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "职位不存在" } },
        { status: 404 }
      );
    }

    // 更新职位
    const job = await prisma.job.update({
      where: { id },
      data: {
        ...(sanitized.title !== undefined && { title: sanitized.title }),
        ...(sanitized.titleEn !== undefined && { titleEn: sanitized.titleEn }),
        ...(sanitized.location !== undefined && { location: sanitized.location }),
        ...(sanitized.type !== undefined && { type: sanitized.type }),
        ...(sanitized.description !== undefined && { description: sanitized.description }),
        ...(sanitized.requirements !== undefined && { requirements: sanitized.requirements }),
        ...(sanitized.salary !== undefined && { salary: sanitized.salary }),
        ...(sanitized.longitude !== undefined && { longitude: sanitized.longitude }),
        ...(sanitized.latitude !== undefined && { latitude: sanitized.latitude }),
        ...(sanitized.published !== undefined && { published: sanitized.published }),
        ...(sanitized.order !== undefined && { order: sanitized.order }),
      },
    });

    // 清除前端缓存并推送搜索引擎
    revalidatePath("/careers");
    invalidateAdminStats();
    pushSearchEngines(["/careers"]);

    // 记录审计日志
    createAuditLog({
      action: "update_job",
      targetType: "job",
      targetId: job.id,
      detail: sanitized,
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
    apiConsole.error("更新职位失败:", error);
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
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新职位失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/jobs/[id] - 删除职位
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

    if (!hasAdminPermission(admin, "jobs:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：职位删除" } },
        { status: 403 }
      );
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

    // 检查是否存在
    const existing = await prisma.job.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "职位不存在" } },
        { status: 404 }
      );
    }

    // 有候选人申请的职位禁止删除（防止级联删除候选人 PII 数据）
    const applicationCount = await prisma.jobApplication.count({
      where: { jobId: id },
    });
    if (applicationCount > 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "HAS_APPLICATIONS",
            message: `该职位已有 ${applicationCount} 份候选人申请，无法删除。建议改为下架以保留候选人数据。`,
          },
        },
        { status: 409 }
      );
    }

    await prisma.$transaction(async (tx) => {
      // 事务内再次校验，避免预检后并发投递导致级联删除候选人数据
      const freshApplicationCount = await tx.jobApplication.count({ where: { jobId: id } });
      if (freshApplicationCount > 0) throw new Error("HAS_APPLICATIONS_RACE");
      await tx.job.delete({ where: { id } });
      await createAuditLogTx(tx, {
        action: "delete_job",
        targetType: "job",
        targetId: id,
        targetLabel: existing.title,
        detail: { title: existing.title, reason },
        reason,
        ...adminAuditContext(admin, request, { authMethod: "step_up" }),
      });
    });

    // 清除前端缓存并推送搜索引擎
    revalidatePath("/careers");
    invalidateAdminStats();
    pushSearchEngines(["/careers"]);

    return NextResponse.json({
      success: true,
      data: { message: "职位已删除" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "HAS_APPLICATIONS_RACE") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "HAS_APPLICATIONS", message: "职位已有新申请，无法删除" },
        },
        { status: 409 }
      );
    }
    if ((error as { code?: string }).code === "P2003") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "HAS_APPLICATIONS", message: "职位已有新申请，无法删除" },
        },
        { status: 409 }
      );
    }
    apiConsole.error("删除职位失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除职位失败" } },
      { status: 500 }
    );
  }
}
