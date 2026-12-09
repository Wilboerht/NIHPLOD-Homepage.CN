import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { maskPhone } from "@/lib/mask-phone";
import { createAuditLog } from "@/lib/audit";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
  markConversationReadForAdmin,
  serializeSupportMessage,
} from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  action: z.enum(["close", "resume_ai"]),
});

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
    const limited = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      include: {
        user: {
          select: {
            id: true,
            nickname: true,
            avatar: true,
            phone: true,
            status: true,
            membershipLevel: true,
          },
        },
        messages: {
          orderBy: { createdAt: "asc" },
          take: 100,
        },
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    await markConversationReadForAdmin(conversation.id);

    const canWrite = hasAdminPermission(admin, "support:conversations:write");
    return NextResponse.json({
      success: true,
      data: {
        conversation: {
          id: conversation.id,
          status: conversation.status,
          latestReportId: conversation.latestReportId,
          lastMessageAt: conversation.lastMessageAt.toISOString(),
          lastUserMessageAt: conversation.lastUserMessageAt?.toISOString() ?? null,
          lastAdminMessageAt: conversation.lastAdminMessageAt?.toISOString() ?? null,
          handoffRequestedAt: conversation.handoffRequestedAt?.toISOString() ?? null,
          assignedAdminId: conversation.assignedAdminId,
          adminUnreadCount: 0,
          userUnreadCount: conversation.userUnreadCount,
        },
        user: {
          id: conversation.user.id,
          nickname: conversation.user.nickname,
          avatar: conversation.user.avatar,
          phone: maskPhone(conversation.user.phone),
          status: conversation.user.status,
          membershipLevel: conversation.user.membershipLevel,
        },
        messages: conversation.messages.map(serializeSupportMessage),
        actions: {
          canReply: canWrite,
          canClose: canWrite && conversation.status !== SUPPORT_STATUS.CLOSED,
          canResumeAi: canWrite && conversation.status !== SUPPORT_STATUS.AI_ACTIVE,
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] detail failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取会话详情失败" } },
      { status: 500 }
    );
  }
}

export async function PATCH(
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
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
        { success: false, error: { code: "INVALID_PARAMS", message: "操作参数无效" } },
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
    const closing = parsed.data.action === "close";
    const nextStatus = closing ? SUPPORT_STATUS.CLOSED : SUPPORT_STATUS.AI_ACTIVE;
    const systemContent = closing
      ? "人工顾问已结束本次会话。您可以继续留言，或再次点击转人工。"
      : "已恢复 AI 顾问，继续为您服务。";

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.supportConversation.update({
        where: { id: conversation.id },
        data: {
          status: nextStatus,
          closedAt: closing ? now : null,
          handoffRequestedAt: null,
          lastMessageAt: now,
          userUnreadCount: { increment: 1 },
        },
      });
      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.SYSTEM,
          content: systemContent,
        },
      });
      return next;
    });

    void createAuditLog({
      action: closing ? "advisor_conversation_close" : "advisor_conversation_resume_ai",
      targetType: "support_conversation",
      targetId: conversation.id,
      detail: { status: updated.status },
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
        status: updated.status,
        closedAt: updated.closedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] patch failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "操作失败，请重试" } },
      { status: 500 }
    );
  }
}
