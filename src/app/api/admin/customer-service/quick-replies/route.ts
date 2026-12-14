import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  title: z.string().trim().min(1, "请填写标题").max(40),
  content: z.string().trim().min(1, "请填写内容").max(2000),
  category: z.string().trim().max(20).optional().nullable(),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
  enabled: z.boolean().optional(),
});

function serialize(row: {
  id: string;
  title: string;
  content: string;
  category: string | null;
  sortOrder: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话查看" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const canManage = hasAdminPermission(admin, "support:conversations:write");
    const rows = await prisma.supportQuickReply.findMany({
      where: canManage ? {} : { enabled: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      take: 200,
    });
    return NextResponse.json({ success: true, data: { replies: rows.map(serialize) } });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] quick replies list failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取快捷回复失败" } },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-write", admin.id);
    if (limited) return limited;

    const parsed = BodySchema.safeParse(await request.json().catch(() => null));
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
    const row = await prisma.supportQuickReply.create({
      data: {
        title: parsed.data.title,
        content: parsed.data.content,
        category: parsed.data.category?.trim() || null,
        sortOrder: parsed.data.sortOrder ?? 100,
        enabled: parsed.data.enabled ?? true,
        createdByAdminId: admin.id,
      },
    });
    void createAuditLog({
      action: "advisor_quick_reply_manage",
      targetType: "support_conversation",
      targetId: row.id,
      detail: { operation: "create", title: row.title },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti,
      adminId: admin.id,
      request,
    });
    return NextResponse.json({ success: true, data: { reply: serialize(row) } });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] quick reply create failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "创建快捷回复失败" } },
      { status: 500 }
    );
  }
}
