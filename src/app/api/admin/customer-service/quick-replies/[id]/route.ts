import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { parseAdminJsonBody } from "@/lib/request-body";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const PatchSchema = z
  .object({
    title: z.string().trim().min(1).max(40).optional(),
    content: z.string().trim().min(1).max(2000).optional(),
    category: z.string().trim().max(20).nullable().optional(),
    sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "没有可更新的字段");

async function requireWrite(request: NextRequest) {
  if (!validateCSRFToken(request)) return { error: csrfForbiddenResponse() };
  const admin = await verifyAuth(request);
  if (!admin) {
    return {
      error: NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      ),
    };
  }
  if (!hasAdminPermission(admin, "support:conversations:write")) {
    return {
      error: NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
        { status: 403 }
      ),
    };
  }
  const limited = await checkAdminRateLimit(request, "support-conversations-write", admin.id);
  if (limited) return { error: limited };
  return { admin };
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await requireWrite(request);
    if (access.error) return access.error;
    const admin = access.admin;
    const { id } = await params;
    if (!validateCUID(id)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "标识无效" } },
        { status: 400 }
      );
    }
    const parsedBody = await parseAdminJsonBody<unknown>(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = PatchSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: parsed.error.issues[0]?.message || "参数无效",
          },
        },
        { status: 400 }
      );
    }
    const existing = await prisma.supportQuickReply.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "快捷回复不存在" } },
        { status: 404 }
      );
    }
    const row = await prisma.$transaction(async (tx) => {
      const updated = await tx.supportQuickReply.update({
        where: { id },
        data: {
          ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
          ...(parsed.data.content !== undefined ? { content: parsed.data.content } : {}),
          ...(parsed.data.category !== undefined
            ? { category: parsed.data.category?.trim() || null }
            : {}),
          ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
          ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        },
      });
      await createAuditLogTx(tx, {
        action: "advisor_quick_reply_manage",
        targetType: "support_quick_reply",
        targetId: id,
        targetLabel: updated.title,
        detail: { operation: "update", title: updated.title },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
      return updated;
    });
    return NextResponse.json({
      success: true,
      data: {
        reply: {
          ...row,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] quick reply update failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "更新快捷回复失败" } },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const access = await requireWrite(request);
    if (access.error) return access.error;
    const admin = access.admin;
    const { id } = await params;
    if (!validateCUID(id)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "标识无效" } },
        { status: 400 }
      );
    }
    const existing = await prisma.supportQuickReply.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "快捷回复不存在" } },
        { status: 404 }
      );
    }
    await prisma.$transaction(async (tx) => {
      await tx.supportQuickReply.delete({ where: { id } });
      await createAuditLogTx(tx, {
        action: "advisor_quick_reply_manage",
        targetType: "support_quick_reply",
        targetId: id,
        targetLabel: existing.title,
        detail: { operation: "delete", title: existing.title },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
    });
    return NextResponse.json({ success: true, data: { id } });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] quick reply delete failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除快捷回复失败" } },
      { status: 500 }
    );
  }
}
