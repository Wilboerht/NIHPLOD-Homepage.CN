import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { ADVISOR_CHANNEL } from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  content: z.string().trim().min(1, "请输入备注内容").max(2000, "备注过长"),
});

async function findConversation(id: string) {
  return prisma.supportConversation.findFirst({
    where: { id, channel: ADVISOR_CHANNEL },
    select: { id: true },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    if (!(await findConversation(id))) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }
    const notes = await prisma.supportNote.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        adminId: true,
        adminName: true,
        content: true,
        createdAt: true,
      },
    });
    return NextResponse.json({
      success: true,
      data: {
        notes: notes.map((note) => ({
          ...note,
          createdAt: note.createdAt.toISOString(),
        })),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] notes list failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取内部备注失败" } },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const parsedBody = await parseAdminJsonBody<unknown>(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = BodySchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: parsed.error.issues[0]?.message || "备注参数无效",
          },
        },
        { status: 400 }
      );
    }
    if (!(await findConversation(id))) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const note = await prisma.$transaction(async (tx) => {
      const created = await tx.supportNote.create({
        data: {
          conversationId: id,
          adminId: admin.id,
          adminName: admin.name || admin.email,
          content: parsed.data.content,
        },
        select: {
          id: true,
          adminId: true,
          adminName: true,
          content: true,
          createdAt: true,
        },
      });
      await createAuditLogTx(tx, {
        action: "advisor_conversation_note",
        targetType: "support_conversation",
        targetId: id,
        detail: { noteId: created.id, contentLength: created.content.length },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
      return created;
    });

    return NextResponse.json({
      success: true,
      data: { note: { ...note, createdAt: note.createdAt.toISOString() } },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] notes create failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "添加内部备注失败" } },
      { status: 500 }
    );
  }
}
