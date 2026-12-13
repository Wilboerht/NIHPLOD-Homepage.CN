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
  hasAdvisorHumanAccess,
  listMessagesPage,
  markConversationReadForAdmin,
  markConversationReadForAdminTx,
  serializeSupportMessage,
} from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const DetailQuerySchema = z.object({
  /** 加载某条消息之前（更早）的一页；游标为消息 id */
  before: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** 显式标记已读：仅在用户主动查看（点击/输入/滚动）时由前端传 1，轮询不写库 */
  markRead: z.enum(["0", "1"]).default("0"),
});

const BodySchema = z.object({
  action: z.enum(["close", "resume_ai"]),
});

function isCuid(value: string | undefined): value is string {
  return !!value && validateCUID(value);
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
    const limited = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const parsed = DetailQuerySchema.safeParse({
      before: new URL(request.url).searchParams.get("before") || undefined,
      limit: new URL(request.url).searchParams.get("limit") || undefined,
      markRead: new URL(request.url).searchParams.get("markRead") || undefined,
    });
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "分页参数无效" } },
        { status: 400 }
      );
    }
    if (parsed.data.before && !isCuid(parsed.data.before)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "游标无效" } },
        { status: 400 }
      );
    }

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
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const page = await listMessagesPage(conversation.id, {
      beforeId: parsed.data.before ?? null,
      limit: parsed.data.limit,
    });

    const adminIds = Array.from(
      new Set(
        page.messages
          .map((message) => message.adminId)
          .filter((adminId): adminId is string => typeof adminId === "string" && adminId.length > 0)
      )
    );
    if (conversation.assignedAdminId && !adminIds.includes(conversation.assignedAdminId)) {
      adminIds.push(conversation.assignedAdminId);
    }
    const admins = adminIds.length
      ? await prisma.admin.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const adminNameById = new Map(admins.map((row) => [row.id, row.name || row.email]));
    const assignedAdminName = conversation.assignedAdminId
      ? adminNameById.get(conversation.assignedAdminId) ?? null
      : null;

    // 仅在显式 markRead=1 且确实有未读时写库，轮询不再产生写放大
    const markedRead = parsed.data.markRead === "1" && conversation.adminUnreadCount > 0;
    const adminUnreadCount = markedRead
      ? await markConversationReadForAdmin(conversation.id)
      : conversation.adminUnreadCount;

    const now = Date.now();
    const aiGenerating =
      !!conversation.aiGeneratingAt &&
      now - conversation.aiGeneratingAt.getTime() < 120000;

    const canWrite = hasAdminPermission(admin, "support:conversations:write");
    const canHumanReply = canWrite && hasAdvisorHumanAccess(conversation.user.membershipLevel);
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
          assignedAdminName,
          adminUnreadCount,
          userUnreadCount: conversation.userUnreadCount,
          aiGenerating,
          aiGeneratingAt: conversation.aiGeneratingAt?.toISOString() ?? null,
        },
        user: {
          id: conversation.user.id,
          nickname: conversation.user.nickname,
          avatar: conversation.user.avatar,
          phone: maskPhone(conversation.user.phone),
          status: conversation.user.status,
          membershipLevel: conversation.user.membershipLevel,
        },
        messages: page.messages.map((message) => ({
          ...serializeSupportMessage(message),
          adminName: message.adminId
            ? adminNameById.get(message.adminId) ?? null
            : null,
        })),
        history: {
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        },
        markedRead,
        actions: {
          canReply: canHumanReply,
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
      select: { id: true, status: true, closedAt: true, stateVersion: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const closing = parsed.data.action === "close";
    // 幂等：重复结束/重复恢复 AI 不再追加系统消息
    if (closing && conversation.status === SUPPORT_STATUS.CLOSED) {
      return NextResponse.json({
        success: true,
        data: {
          status: conversation.status,
          closedAt: conversation.closedAt?.toISOString() ?? null,
          idempotent: true,
        },
      });
    }
    if (!closing && conversation.status === SUPPORT_STATUS.AI_ACTIVE) {
      return NextResponse.json({
        success: true,
        data: { status: conversation.status, closedAt: null, idempotent: true },
      });
    }

    const now = new Date();
    const nextStatus = closing ? SUPPORT_STATUS.CLOSED : SUPPORT_STATUS.AI_ACTIVE;
    const systemContent = closing
      ? "人工顾问已结束本次会话。您可以继续留言，或再次点击转人工。"
      : "已恢复 AI 顾问，继续为您服务。";

    let updated;
    try {
      updated = await prisma.$transaction(async (tx) => {
        const systemMessage = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.SYSTEM,
            content: systemContent,
          },
        });
        await transitionSupportConversation(tx, {
          conversationId: conversation.id,
          toStatus: nextStatus,
          fromStatuses: closing
            ? [SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE]
            : [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE, SUPPORT_STATUS.CLOSED],
          expectedStateVersion: conversation.stateVersion,
          data: {
            closedAt: closing ? now : null,
            handoffRequestedAt: null,
            lastMessageAt: systemMessage.createdAt,
            userUnreadCount: { increment: 1 },
          },
        });
        await markConversationReadForAdminTx(tx, conversation.id, now);
        return tx.supportConversation.findUniqueOrThrow({ where: { id: conversation.id } });
      });
    } catch (error) {
      if (isSupportStateConflict(error)) {
        return NextResponse.json(
          { success: false, error: { code: "SUPPORT_STATE_CONFLICT", message: error.message } },
          { status: 409 }
        );
      }
      throw error;
    }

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
