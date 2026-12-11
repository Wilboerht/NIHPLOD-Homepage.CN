import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  ADVISOR_HANDOFF_MESSAGE,
  advisorAuthOptions,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  hasAdvisorHumanAccess,
  isSupportReportId,
  loadAdvisorMember,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import { notifySupportHandoff } from "@/lib/support-notify";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";

export const dynamic = "force-dynamic";

export const POST = withUserOrOAuthAuth(
  async (request: NextRequest, payload) => {
    const user = await loadAdvisorMember(payload.id);
    if (!user || user.status !== "ACTIVE") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ACCOUNT_UNAVAILABLE", message: "当前账号不可用，请联系客服" },
        },
        { status: 403 }
      );
    }
    if (!hasAdvisorAccess(user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_MEMBERSHIP_REQUIRED",
            message: "银卡及以上会员可使用专属护肤顾问",
          },
          data: { membershipLevel: user.membershipLevel },
        },
        { status: 403 }
      );
    }
    if (!hasAdvisorHumanAccess(user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_HUMAN_MEMBER_REQUIRED",
            message: "人工专属护肤顾问为钻石卡权益；当前等级仅可使用 AI 顾问",
          },
          data: { membershipLevel: user.membershipLevel },
        },
        { status: 403 }
      );
    }

    let reportSessionId: string | null = null;
    try {
      const body = (await request.json()) as Record<string, unknown> | null;
      if (body && isSupportReportId(body.reportSessionId)) {
        reportSessionId = body.reportSessionId;
      }
    } catch {
      reportSessionId = null;
    }

    const limit = await rateLimit(`advisor-handoff:${user.id}`, "chat-user");
    if (!limit.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    const conversation = await getOrCreateAdvisorConversation(user.id);
    if (
      conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE
    ) {
      return NextResponse.json({
        success: true,
        data: {
          status: conversation.status,
          handoffRequestedAt: conversation.handoffRequestedAt?.toISOString() ?? null,
        },
      });
    }

    const now = new Date();
    let updated: Awaited<ReturnType<typeof transitionSupportConversation>>;
    try {
      updated = await prisma.$transaction(async (tx) => {
        const next = await transitionSupportConversation(tx, {
          conversationId: conversation.id,
          toStatus: SUPPORT_STATUS.HUMAN_REQUESTED,
          fromStatuses: [SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.CLOSED],
          data: {
            handoffRequestedAt: now,
            closedAt: null,
            lastMessageAt: now,
            adminUnreadCount: { increment: 1 },
            ...(reportSessionId ? { latestReportId: reportSessionId } : {}),
          },
        });
        await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.SYSTEM,
            content: ADVISOR_HANDOFF_MESSAGE,
          },
        });
        return next;
      });
    } catch (error) {
      if (!isSupportStateConflict(error)) throw error;
      const current = await prisma.supportConversation.findUniqueOrThrow({
        where: { id: conversation.id },
      });
      return NextResponse.json({
        success: true,
        data: {
          status: current.status,
          handoffRequestedAt: current.handoffRequestedAt?.toISOString() ?? null,
        },
      });
    }

    notifySupportHandoff({
      conversationId: updated.id,
      userId: user.id,
      userLabel: user.nickname || user.id,
      membershipLevel: user.membershipLevel,
      handoffAt: now,
    });

    return NextResponse.json({
      success: true,
      data: {
        status: updated.status,
        handoffRequestedAt: now.toISOString(),
      },
    });
  },
  advisorAuthOptions()
);
