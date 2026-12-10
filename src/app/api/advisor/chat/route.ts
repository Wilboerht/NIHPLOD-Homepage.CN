import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  ADVISOR_CHANNEL,
  advisorAuthOptions,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  listMessagesPage,
  markConversationReadForUser,
  readProfileData,
} from "@/lib/advisor-support";
import {
  ADVISOR_AI_CONSENT_NOTICE,
  ADVISOR_AI_CONSENT_NOTICE_HASH,
  ADVISOR_AI_CONSENT_VERSION,
  getAdvisorAiConsent,
} from "@/lib/advisor-consent";

export const dynamic = "force-dynamic";

function serializeMessage(message: {
  id: string;
  senderType: string;
  adminId: string | null;
  clientMessageId: string | null;
  content: string;
  metadata: unknown;
  createdAt: Date;
}) {
  return {
    id: message.id,
    senderType: message.senderType,
    clientMessageId: message.clientMessageId,
    content: message.content,
    metadata: message.metadata ?? null,
    createdAt: message.createdAt.toISOString(),
  };
}

export const GET = withUserOrOAuthAuth(async (_request: NextRequest, payload) => {
  const user = await prisma.user.findUnique({
    where: { id: payload.id },
    select: {
      id: true,
      nickname: true,
      avatar: true,
      status: true,
      membershipLevel: true,
    },
  });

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

  const readLimit = await rateLimit(`advisor-chat-read:${user.id}`, "default", {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (!readLimit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }

  const conversation = await getOrCreateAdvisorConversation(user.id);
  const [page, profile, consent] = await Promise.all([
    listMessagesPage(conversation.id, { limit: 50 }),
    prisma.advisorProfile.findUnique({ where: { userId: user.id } }),
    getAdvisorAiConsent(user.id),
  ]);
  if (conversation.userUnreadCount > 0) {
    await markConversationReadForUser(conversation.id);
  }
  const aiConsentGranted = consent?.version === ADVISOR_AI_CONSENT_VERSION;

  return NextResponse.json({
    success: true,
    data: {
      access: {
        allowed: true,
        membershipLevel: user.membershipLevel,
      },
      user: {
        id: user.id,
        nickname: user.nickname,
        avatar: user.avatar,
      },
      conversation: {
        id: conversation.id,
        channel: ADVISOR_CHANNEL,
        status: conversation.status,
        latestReportId: conversation.latestReportId,
        lastMessageAt: conversation.lastMessageAt.toISOString(),
        handoffRequestedAt: conversation.handoffRequestedAt?.toISOString() ?? null,
      },
      consent: {
        required: !aiConsentGranted,
        granted: aiConsentGranted,
        version: ADVISOR_AI_CONSENT_VERSION,
        noticeHash: ADVISOR_AI_CONSENT_NOTICE_HASH,
        grantedAt: aiConsentGranted ? consent?.grantedAt.toISOString() ?? null : null,
        // 已同意后仍返回当前说明，供“查看 AI 处理说明”入口展示
        notice: ADVISOR_AI_CONSENT_NOTICE,
      },
      profile: readProfileData(profile?.data),
      messages: page.messages.map(serializeMessage),
      history: {
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
    },
  });
}, advisorAuthOptions());
