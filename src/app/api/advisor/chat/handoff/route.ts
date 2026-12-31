import { NextRequest, NextResponse } from "next/server";
import { BODY_LIMITS } from "@/lib/body-limits";
import { readJsonBodyCappedOrNull } from "@/lib/request-body";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  advisorAuthOptions,
  buildAdvisorHandoffMessage,
  getAdvisorQueuePosition,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  hasAdvisorHumanAccess,
  isSupportReportId,
  loadAdvisorMember,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import { getAdvisorHumanServiceInfo } from "@/lib/advisor-service-hours";
import { resolveOwnedReportSessionId } from "@/lib/advisor-report-ownership";
import { notifySupportHandoff } from "@/lib/support-notify";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import { clearAdvisorHandoffBrief } from "@/lib/advisor-handoff-summary";

export const dynamic = "force-dynamic";

export const POST = withUserOrOAuthAuth(async (request: NextRequest, payload) => {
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

  const humanService = getAdvisorHumanServiceInfo();
  let reportSessionCandidate: string | null = null;
  try {
    const body = await readJsonBodyCappedOrNull<Record<string, unknown>>(
      request,
      BODY_LIMITS.defaultJson
    );
    if (body && isSupportReportId(body.reportSessionId)) {
      reportSessionCandidate = body.reportSessionId;
    }
  } catch {
    reportSessionCandidate = null;
  }
  // 转人工时同样校验报告归属，避免将他人报告 ID 写入会话 latestReportId
  const reportSessionId = await resolveOwnedReportSessionId(user.id, reportSessionCandidate);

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
        queuePosition: await getAdvisorQueuePosition(conversation),
        humanService,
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
          // adminUnreadCount 只统计用户真实消息未读；转人工待办由 status=HUMAN_REQUESTED 表达，
          // 系统提示消息不计入未读，避免与 markConversationReadForAdmin 重算口径冲突
          ...(reportSessionId ? { latestReportId: reportSessionId } : {}),
        },
      });
      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.SYSTEM,
          content: buildAdvisorHandoffMessage("request", humanService),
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
        queuePosition: await getAdvisorQueuePosition(current),
        humanService,
      },
    });
  }

  await clearAdvisorHandoffBrief(conversation.id);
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
      queuePosition: await getAdvisorQueuePosition({
        id: updated.id,
        status: updated.status,
        handoffRequestedAt: now,
      }),
      humanService,
    },
  });
}, advisorAuthOptions());
