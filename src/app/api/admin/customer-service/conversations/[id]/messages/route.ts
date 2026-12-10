import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  content: z.string().trim().min(1).max(2000),
});

export async function POST(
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
    if (!hasAdminPermission(admin, "support:conversations:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话回复" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const parsed = BodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "回复内容需为 1-2000 个字符" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true, status: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const now = new Date();
    const message = await prisma.$transaction(async (tx) => {
      const created = await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.ADMIN,
          adminId: admin.id,
          content: parsed.data.content,
        },
      });
      await tx.supportConversation.update({
        where: { id: conversation.id },
        data: {
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
          closedAt: null,
          handoffRequestedAt: null,
          assignedAdminId: admin.id,
          lastMessageAt: created.createdAt,
          lastAdminMessageAt: created.createdAt,
          userUnreadCount: { increment: 1 },
          adminUnreadCount: 0,
        },
      });
      await tx.supportMessage.updateMany({
        where: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.USER,
          readByAdminAt: null,
        },
        data: { readByAdminAt: now },
      });
      return created;
    });

    void createAuditLog({
      action: "advisor_conversation_reply",
      targetType: "support_conversation",
      targetId: conversation.id,
      detail: {
        messageId: message.id,
        contentLength: message.content.length,
      },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti,
      adminId: admin.id,
      request,
    });

    return NextResponse.json({
      success: true,
      data: {
        message: {
          id: message.id,
          senderType: message.senderType,
          adminId: message.adminId,
          content: message.content,
          createdAt: message.createdAt.toISOString(),
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] reply failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "回复失败，请重试" } },
      { status: 500 }
    );
  }
}
