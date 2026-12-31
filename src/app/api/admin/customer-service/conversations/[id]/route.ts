import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { maskPhone } from "@/lib/mask-phone";
import { createAuditLog, createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
  hasAdvisorHumanAccess,
  listMessagesPage,
  markConversationReadForAdminTx,
  serializeSupportMessageForAdmin,
} from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";
import { scheduleAdvisorHandoffBrief } from "@/lib/advisor-handoff-summary";

export const dynamic = "force-dynamic";

const DetailQuerySchema = z.object({
  /** 加载某条消息之前（更早）的一页；游标为消息 id */
  before: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** 兼容旧客户端：已读改为 POST /read，GET 不再写库 */
  markRead: z.enum(["0", "1"]).optional(),
  /** 首次打开会话时传 1，写入去重后的查看审计；轮询不传 */
  auditView: z.enum(["0", "1"]).default("0"),
});

const BodySchema = z.object({
  action: z.enum(["close", "resume_ai"]),
});

function isCuid(value: string | undefined): value is string {
  return !!value && validateCUID(value);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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

    const parsed = DetailQuerySchema.safeParse({
      before: new URL(request.url).searchParams.get("before") || undefined,
      limit: new URL(request.url).searchParams.get("limit") || undefined,
      markRead: new URL(request.url).searchParams.get("markRead") || undefined,
      auditView: new URL(request.url).searchParams.get("auditView") || undefined,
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
        _count: { select: { notes: true } },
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
    if (conversation.lastClosedByAdminId && !adminIds.includes(conversation.lastClosedByAdminId)) {
      adminIds.push(conversation.lastClosedByAdminId);
    }
    const admins = adminIds.length
      ? await prisma.admin.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const adminNameById = new Map(admins.map((row) => [row.id, row.name || row.email]));
    const assignedAdminName = conversation.assignedAdminId
      ? (adminNameById.get(conversation.assignedAdminId) ?? null)
      : null;
    const latestCsat = await prisma.supportCsat.findFirst({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: "desc" },
      select: { rating: true, comment: true, createdAt: true, supportAdminId: true },
    });

    {
      // 查看审计由服务端强制记录（不再信任客户端 auditView 参数）；
      // 同一管理员/会话 5 分钟内合并一条，避免轮询刷审计。
      const recentView = await prisma.auditLog.findFirst({
        where: {
          action: "advisor_conversation_view",
          targetType: "support_conversation",
          targetId: conversation.id,
          adminId: admin.id,
          createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
        },
        select: { id: true },
      });
      if (!recentView) {
        await createAuditLog({
          action: "advisor_conversation_view",
          targetType: "support_conversation",
          targetId: conversation.id,
          detail: { messageCount: page.messages.length, status: conversation.status },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
      }
    }

    const now = Date.now();
    const aiGenerating =
      !!conversation.aiGeneratingAt && now - conversation.aiGeneratingAt.getTime() < 120000;

    const canWrite = hasAdminPermission(admin, "support:conversations:write");
    const canHumanReply = canWrite && hasAdvisorHumanAccess(conversation.user.membershipLevel);
    const isHumanStatus =
      conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE;
    // 与 PATCH/回复接口的归属校验保持一致：非 owner 不能操作他人接待中的会话
    const canOperateConversation =
      !conversation.assignedAdminId ||
      conversation.assignedAdminId === admin.id ||
      admin.role === "owner";
    const canRelease =
      canWrite &&
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE &&
      conversation.assignedAdminId === admin.id;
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
          tags: conversation.tags,
          notesCount: conversation._count?.notes ?? 0,
          lastClosedAt: conversation.lastClosedAt?.toISOString() ?? null,
          lastClosedByAdminId: conversation.lastClosedByAdminId ?? null,
          adminUnreadCount: conversation.adminUnreadCount,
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
          ...serializeSupportMessageForAdmin(message),
          adminName: message.adminId ? (adminNameById.get(message.adminId) ?? null) : null,
        })),
        history: {
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        },
        csat: latestCsat
          ? {
              rating: latestCsat.rating,
              comment: latestCsat.comment ?? null,
              createdAt: latestCsat.createdAt.toISOString(),
              supportAdminName: latestCsat.supportAdminId
                ? (adminNameById.get(latestCsat.supportAdminId) ?? null)
                : null,
            }
          : null,
        actions: {
          // 回复必须由当前接待人发出（owner 可查看/关闭/转接，但不能直接抢占他人会话回复）
          canReply:
            canHumanReply &&
            (!conversation.assignedAdminId || conversation.assignedAdminId === admin.id),
          canClaim: canWrite && conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED,
          canRelease,
          canTransfer: canWrite && isHumanStatus && canOperateConversation,
          canClose:
            canWrite && canOperateConversation && conversation.status !== SUPPORT_STATUS.CLOSED,
          canResumeAi:
            canWrite && canOperateConversation && conversation.status !== SUPPORT_STATUS.AI_ACTIVE,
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

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
        { success: false, error: { code: "INVALID_PARAMS", message: "操作参数无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: {
        id: true,
        status: true,
        closedAt: true,
        lastClosedAt: true,
        lastClosedByAdminId: true,
        stateVersion: true,
        assignedAdminId: true,
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    if (
      conversation.assignedAdminId &&
      conversation.assignedAdminId !== admin.id &&
      admin.role !== "owner"
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "只能操作自己接待的会话" } },
        { status: 403 }
      );
    }

    const closing = parsed.data.action === "close";
    // 幂等：重复结束/重复恢复 AI 不再追加系统消息
    if (closing && conversation.status === SUPPORT_STATUS.CLOSED) {
      // 兼容历史已关闭但未落 lastClosedAt 的数据：首次重复关闭时补齐一次，保证 CSAT/KPI 可统计。
      if (!conversation.lastClosedAt) {
        await prisma.supportConversation.updateMany({
          where: { id: conversation.id, status: SUPPORT_STATUS.CLOSED, lastClosedAt: null },
          data: {
            lastClosedAt: conversation.closedAt ?? new Date(),
            lastClosedByAdminId: admin.id,
          },
        });
      }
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
      ? conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE
        ? "人工顾问已结束本次会话，人工沟通记录已同步；您可以继续留言，或再次点击转人工。"
        : "本次顾问会话已结束。您可以继续留言，或再次点击转人工。"
      : "已恢复 AI 顾问，已同步人工沟通记录，请继续描述您的问题。";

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
            ? [
                SUPPORT_STATUS.AI_ACTIVE,
                SUPPORT_STATUS.HUMAN_REQUESTED,
                SUPPORT_STATUS.HUMAN_ACTIVE,
              ]
            : [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE, SUPPORT_STATUS.CLOSED],
          expectedStateVersion: conversation.stateVersion,
          data: {
            closedAt: closing ? now : null,
            handoffRequestedAt: null,
            lastMessageAt: systemMessage.createdAt,
            // userUnreadCount 只统计未读客服 ADMIN 消息；SYSTEM 系统提示不增加未读
            aiGeneratingAt: null,
            // 关闭时记录本轮结束时间；仅实际人工接待中的会话归属到该客服，
            // 避免管理员关闭 AI-only 会话后被错误计入人工客服 KPI。
            ...(closing
              ? {
                  lastClosedAt: now,
                  lastClosedByAdminId:
                    conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE ? admin.id : null,
                }
              : {}),
            // 关闭/恢复 AI 后释放接待归属，避免“接待人”残留和旧 lease 阻塞新客服。
            assignedAdminId: null,
            assignedAdminAt: null,
          },
        });
        await markConversationReadForAdminTx(tx, conversation.id, now);
        await createAuditLogTx(tx, {
          action: closing ? "advisor_conversation_close" : "advisor_conversation_resume_ai",
          targetType: "support_conversation",
          targetId: conversation.id,
          detail: {
            previousStatus: conversation.status,
            status: nextStatus,
            systemMessageId: systemMessage.id,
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

    if (
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE ||
      conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED
    ) {
      scheduleAdvisorHandoffBrief(conversation.id);
    }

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
