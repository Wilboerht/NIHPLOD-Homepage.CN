import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { parseAdminJsonBody } from "@/lib/request-body";

type RouteParams = { params: Promise<{ id: string }> };

// 更新分类夹 Schema
const UpdateFolderSchema = z.object({
  name: z.string().min(1).max(50).optional(),
  description: z.string().max(200).optional().nullable(),
  order: z.number().int().min(0).optional(),
});

// GET /api/admin/application-folders/[id] - 获取分类夹详情
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "applications:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：简历查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const folder = await prisma.applicationFolder.findUnique({
      where: { id },
      include: {
        _count: {
          select: { applications: true },
        },
      },
    });

    if (!folder) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "分类夹不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        ...folder,
        applicationCount: folder._count.applications,
        createdAt: folder.createdAt.toISOString(),
        updatedAt: folder.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    apiConsole.error("获取分类夹详情失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取分类夹详情失败" } },
      { status: 500 }
    );
  }
}

// PATCH /api/admin/application-folders/[id] - 更新分类夹
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "applications:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：简历编辑" } },
        { status: 403 }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const validated = UpdateFolderSchema.parse(body);

    const existing = await prisma.applicationFolder.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "分类夹不存在" } },
        { status: 404 }
      );
    }

    const auditDetail = {
      fields: Object.keys(validated),
      name: validated.name,
      order: validated.order,
    };
    const auditId = await beginAuditLog({
      action: "update_application_folder",
      targetType: "application_folder",
      targetId: id,
      detail: auditDetail,
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    const folder = await prisma.applicationFolder
      .update({
        where: { id },
        data: validated,
      })
      .catch(async (error) => {
        await finishAuditLog(auditId, "FAILURE", auditDetail, id);
        throw error;
      });

    await finishAuditLog(auditId, "SUCCESS", auditDetail, id);

    return NextResponse.json({
      success: true,
      data: {
        ...folder,
        createdAt: folder.createdAt.toISOString(),
        updatedAt: folder.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: error.issues[0].message } },
        { status: 400 }
      );
    }
    apiConsole.error("更新分类夹失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新分类夹失败" } },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/application-folders/[id] - 删除分类夹
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "applications:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：简历编辑" } },
        { status: 403 }
      );
    }

    const { id } = await params;

    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const rateLimitResponse2 = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (rateLimitResponse2) return rateLimitResponse2;

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

    const existing = await prisma.applicationFolder.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "分类夹不存在" } },
        { status: 404 }
      );
    }

    // 删除分类夹（关联的申请会自动设为 null）
    const auditDetail = { name: existing.name };
    const auditId = await beginAuditLog({
      action: "delete_application_folder",
      targetType: "application_folder",
      targetId: id,
      detail: auditDetail,
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    await prisma.applicationFolder.delete({ where: { id } }).catch(async (error) => {
      await finishAuditLog(auditId, "FAILURE", auditDetail, id);
      throw error;
    });

    await finishAuditLog(auditId, "SUCCESS", auditDetail, id);

    return NextResponse.json({
      success: true,
      data: { message: "分类夹已删除" },
    });
  } catch (error) {
    apiConsole.error("删除分类夹失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除分类夹失败" } },
      { status: 500 }
    );
  }
}
