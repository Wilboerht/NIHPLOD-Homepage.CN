import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  advisorAuthOptions,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  loadAdvisorMember,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import { scheduleAdvisorHandoffBrief } from "@/lib/advisor-handoff-summary";

export const dynamic = "force-dynamic";

/**
 * 用户主动取消等待人工 / 结束人工接待并返回 AI 顾问。
 * - HUMAN_REQUESTED → AI_ACTIVE（取消排队/留言）
 * - HUMAN_ACTIVE → AI_ACTIVE（结束人工接待，释放客服占用名额）
 * - 已在 AI_ACTIVE / CLOSED：幂等返回当前状态
 */
export const POST = withUserOrOAuthAuth(async (_request: NextRequest, payload) => {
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

  const limit = await rateLimit(`advisor-handoff-cancel:${user.id}`, "chat-user");
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }

  const conversation = await getOrCreateAdvisorConversation(user.id);
  if (
    conversation.status === SUPPORT_STATUS.AI_ACTIVE ||
    conversation.status === SUPPORT_STATUS.CLOSED
  ) {
    return NextResponse.json({
      success: true,
      data: { status: conversation.status },
    });
  }

  const now = new Date();
  let resumedFromHuman = false;
  try {
    await prisma.$transaction(async (tx) => {
      const latest = await tx.supportConversation.findUnique({
        where: { id: conversation.id },
        select: { status: true },
      });
      const previousStatus = latest?.status;
      resumedFromHuman = previousStatus === SUPPORT_STATUS.HUMAN_ACTIVE;
      await transitionSupportConversation(tx, {
        conversationId: conversation.id,
        toStatus: SUPPORT_STATUS.AI_ACTIVE,
        fromStatuses: [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE],
        data: {
          handoffRequestedAt: null,
          closedAt: null,
          assignedAdminId: null,
          assignedAdminAt: null,
          aiGeneratingAt: null,
          lastMessageAt: now,
        },
      });
      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.SYSTEM,
          content: resumedFromHuman
            ? "您已结束人工服务，AI 顾问已同步人工沟通记录并继续为您服务。"
            : "已取消转人工，AI 顾问继续为您服务。",
        },
      });
    });
  } catch (error) {
    if (!isSupportStateConflict(error)) throw error;
    const current = await prisma.supportConversation.findUnique({
      where: { id: conversation.id },
      select: { status: true },
    });
    return NextResponse.json({
      success: true,
      data: { status: current?.status ?? SUPPORT_STATUS.AI_ACTIVE },
    });
  }

  if (resumedFromHuman) {
    scheduleAdvisorHandoffBrief(conversation.id);
  }

  return NextResponse.json({
    success: true,
    data: { status: SUPPORT_STATUS.AI_ACTIVE },
  });
}, advisorAuthOptions());
