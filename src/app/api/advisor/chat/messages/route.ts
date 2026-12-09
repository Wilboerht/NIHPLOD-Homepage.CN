import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { requestAdvisorChat } from "@/lib/advisor-internal";
import {
  ADVISOR_HANDOFF_MESSAGE,
  buildAdvisorHistory,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  isAdvisorHandoffRequest,
  isSupportReportId,
  listRecentMessages,
  loadAdvisorMember,
  markConversationReadForUser,
  mergeProfileData,
  profileJson,
  readProfileData,
  sanitizeProfilePatch,
  serializeSupportMessage,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import {
  ADVISOR_AI_CONSENT_NOTICE,
  ADVISOR_AI_CONSENT_VERSION,
  hasAdvisorAiConsent,
} from "@/lib/advisor-consent";
import { notifySupportHandoff } from "@/lib/support-notify";

export const dynamic = "force-dynamic";

const CLIENT_MESSAGE_ID_RE = /^[0-9A-Za-z_-]{8,128}$/;

export const GET = withUserOrOAuthAuth(
  async (request: NextRequest, payload) => {
    const user = await loadAdvisorMember(payload.id);
    if (!user || user.status !== "ACTIVE" || !hasAdvisorAccess(user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ADVISOR_UNAVAILABLE", message: "当前账号暂不可使用护肤顾问" },
        },
        { status: 403 }
      );
    }

    const readLimit = await rateLimit(`advisor-chat-messages-read:${user.id}`, "default", {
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
    const limit = Number(request.nextUrl.searchParams.get("limit") || 50);
    const messages = await listRecentMessages(conversation.id, Number.isFinite(limit) ? limit : 50);
    if (conversation.userUnreadCount > 0) {
      await markConversationReadForUser(conversation.id);
    }

    return NextResponse.json({
      success: true,
      data: {
        conversation: {
          id: conversation.id,
          status: conversation.status,
          latestReportId: conversation.latestReportId,
          lastMessageAt: conversation.lastMessageAt.toISOString(),
        },
        messages: messages.map(serializeSupportMessage),
      },
    });
  },
  { requireLegalConsent: true }
);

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
        },
        { status: 403 }
      );
    }

    const limit = await rateLimit(`advisor-chat:${user.id}`, "chat-user");
    if (!limit.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "发送过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数无效" } },
        { status: 400 }
      );
    }

    const record = body as Record<string, unknown>;
    const content = typeof record.content === "string" ? record.content.trim() : "";
    const clientMessageId =
      typeof record.clientMessageId === "string" ? record.clientMessageId : "";
    const reportSessionId = isSupportReportId(record.reportSessionId)
      ? record.reportSessionId
      : null;

    if (!content || content.length > 2000) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_CONTENT", message: "消息需为 1-2000 个字符" } },
        { status: 400 }
      );
    }
    if (!CLIENT_MESSAGE_ID_RE.test(clientMessageId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_CLIENT_MESSAGE_ID", message: "消息标识无效" } },
        { status: 400 }
      );
    }

    const wantsHandoff = isAdvisorHandoffRequest(content);
    if (!wantsHandoff && !(await hasAdvisorAiConsent(user.id))) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_AI_CONSENT_REQUIRED",
            message: "请先阅读并同意护肤顾问 AI 处理说明",
            notice: ADVISOR_AI_CONSENT_NOTICE,
            version: ADVISOR_AI_CONSENT_VERSION,
          },
        },
        { status: 403 }
      );
    }

    const conversation = await getOrCreateAdvisorConversation(user.id);
    let userMessage = await prisma.supportMessage.findUnique({
      where: {
        conversationId_clientMessageId: {
          conversationId: conversation.id,
          clientMessageId,
        },
      },
    });

    if (!userMessage) {
      try {
        userMessage = await prisma.$transaction(async (tx) => {
          const created = await tx.supportMessage.create({
            data: {
              conversationId: conversation.id,
              senderType: SUPPORT_SENDER.USER,
              content,
              clientMessageId,
            },
          });
          const nextStatus =
            conversation.status === SUPPORT_STATUS.CLOSED
              ? SUPPORT_STATUS.AI_ACTIVE
              : conversation.status;
          await tx.supportConversation.update({
            where: { id: conversation.id },
            data: {
              status: nextStatus,
              closedAt: null,
              lastMessageAt: created.createdAt,
              lastUserMessageAt: created.createdAt,
              adminUnreadCount: { increment: 1 },
            },
          });
          return created;
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          userMessage = await prisma.supportMessage.findUnique({
            where: {
              conversationId_clientMessageId: {
                conversationId: conversation.id,
                clientMessageId,
              },
            },
          });
        } else {
          throw error;
        }
      }
    }

    if (!userMessage) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "MESSAGE_CREATE_FAILED", message: "消息发送失败，请重试" },
        },
        { status: 500 }
      );
    }

    const current = await prisma.supportConversation.findUniqueOrThrow({
      where: { id: conversation.id },
    });
    const aiAlreadyReplied = await prisma.supportMessage.findFirst({
      where: {
        conversationId: conversation.id,
        senderType: SUPPORT_SENDER.AI,
        inReplyToMessageId: userMessage.id,
      },
      select: { id: true },
    });

    if (aiAlreadyReplied) {
      const messages = await listRecentMessages(conversation.id);
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: { conversation: current, messages: messages.map(serializeSupportMessage) },
      });
    }

    // 人工接待中：只落用户消息，等待管理员回复，不再调用 AI。
    if (
      current.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
      current.status === SUPPORT_STATUS.HUMAN_ACTIVE
    ) {
      const messages = await listRecentMessages(conversation.id);
      return NextResponse.json({
        success: true,
        data: {
          conversation: current,
          messages: messages.map(serializeSupportMessage),
          aiSkipped: true,
        },
      });
    }

    if (isAdvisorHandoffRequest(content)) {
      const now = new Date();
      const updated = await prisma.$transaction(async (tx) => {
        const next = await tx.supportConversation.update({
          where: { id: conversation.id },
          data: {
            status: SUPPORT_STATUS.HUMAN_REQUESTED,
            handoffRequestedAt: now,
            closedAt: null,
            lastMessageAt: now,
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
      notifySupportHandoff({
        conversationId: updated.id,
        userId: user.id,
        userLabel: user.nickname || user.id,
        membershipLevel: user.membershipLevel,
        handoffAt: updated.handoffRequestedAt ?? now,
      });
      const messages = await listRecentMessages(conversation.id);
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: {
          conversation: updated,
          messages: messages.map(serializeSupportMessage),
          handoffRequested: true,
        },
      });
    }

    if (!(await hasAdvisorAiConsent(user.id))) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_AI_CONSENT_REQUIRED",
            message: "请先阅读并同意护肤顾问 AI 处理说明",
            notice: ADVISOR_AI_CONSENT_NOTICE,
            version: ADVISOR_AI_CONSENT_VERSION,
          },
        },
        { status: 403 }
      );
    }

    if (current.status === SUPPORT_STATUS.CLOSED) {
      await prisma.supportConversation.update({
        where: { id: conversation.id },
        data: { status: SUPPORT_STATUS.AI_ACTIVE, closedAt: null },
      });
    }

    const profile = await prisma.advisorProfile.findUnique({ where: { userId: user.id } });
    const profileData = readProfileData(profile?.data);
    const reportId = reportSessionId ?? current.latestReportId;
    const aiResult = await requestAdvisorChat(
      {
        userId: user.id,
        requestId: userMessage.clientMessageId ?? userMessage.id,
        messages: await buildAdvisorHistory(conversation.id),
        profile: profileData,
        reportSessionId: reportId,
      },
      { timeoutMs: 60000 }
    );

    if (!aiResult.ok) {
      const status =
        aiResult.status === 429 ? 429 : aiResult.status === 503 ? 503 : 502;
      return NextResponse.json(
        {
          success: false,
          error: {
            code:
              status === 503
                ? "ADVISOR_AI_BUSY"
                : aiResult.code === "USER_LIMIT"
                  ? "AI_USER_LIMIT"
                  : "ADVISOR_AI_UNAVAILABLE",
            message: aiResult.message || "护肤顾问暂时无法回复，请稍后重试",
          },
          data: { clientMessageId },
        },
        { status }
      );
    }

    const reply = aiResult.data.reply?.trim();
    if (!reply) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ADVISOR_AI_EMPTY", message: "护肤顾问暂时无法回复，请稍后重试" },
          data: { clientMessageId },
        },
        { status: 502 }
      );
    }

    // AI 生成期间用户可能已转人工/管理员已结束会话；此时丢弃迟到的 AI 回复，避免覆盖人工接待。
    const latestConversation = await prisma.supportConversation.findUnique({
      where: { id: conversation.id },
      select: { status: true },
    });
    if (!latestConversation || latestConversation.status !== SUPPORT_STATUS.AI_ACTIVE) {
      const messages = await listRecentMessages(conversation.id);
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: {
          conversation: latestConversation,
          messages: messages.map(serializeSupportMessage),
          aiSkipped: true,
        },
      });
    }

    const patch = sanitizeProfilePatch(aiResult.data.profilePatch);
    const mergedData = mergeProfileData(profile?.data, patch);
    const lastPlan = patch["上次方案"] ?? profile?.lastPlan ?? null;
    const stageStartedAt = patch["阶段开始"]
      ? new Date(`${patch["阶段开始"]}T00:00:00+08:00`)
      : undefined;
    const followUpAt = patch["随访时间"]
      ? new Date(`${patch["随访时间"]}T00:00:00+08:00`)
      : undefined;
    const nextReportId = aiResult.data.reportUsed
      ? (aiResult.data.reportSessionId ?? reportId ?? null)
      : current.latestReportId;

    let aiMessage: Awaited<ReturnType<typeof prisma.supportMessage.create>> | null = null;
    try {
      aiMessage = await prisma.$transaction(async (tx) => {
        const created = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.AI,
            content: reply,
            inReplyToMessageId: userMessage.id,
            metadata: {
              provider: aiResult.data.usage?.provider ?? null,
              model: aiResult.data.usage?.model ?? null,
              reportUsed: Boolean(aiResult.data.reportUsed),
            },
          },
        });
        await tx.supportConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: created.createdAt,
            latestReportId: nextReportId,
          },
        });
        await tx.advisorProfile.upsert({
          where: { userId: user.id },
          create: {
            userId: user.id,
            data: profileJson(mergedData),
            version: 1,
            lastReportId: nextReportId,
            lastPlan: lastPlan ?? undefined,
            stageStartedAt:
              stageStartedAt && !Number.isNaN(stageStartedAt.getTime())
                ? stageStartedAt
                : undefined,
            followUpAt: followUpAt && !Number.isNaN(followUpAt.getTime()) ? followUpAt : undefined,
          },
          update: {
            data: profileJson(mergedData),
            version: { increment: 1 },
            lastReportId: nextReportId ?? undefined,
            lastPlan: lastPlan ?? undefined,
            stageStartedAt:
              stageStartedAt && !Number.isNaN(stageStartedAt.getTime())
                ? stageStartedAt
                : undefined,
            followUpAt: followUpAt && !Number.isNaN(followUpAt.getTime()) ? followUpAt : undefined,
          },
        });
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await prisma.supportMessage.findFirst({
          where: { inReplyToMessageId: userMessage.id },
        });
        if (existing) {
          const messages = await listRecentMessages(conversation.id);
          await markConversationReadForUser(conversation.id);
          return NextResponse.json({
            success: true,
            data: {
              conversation: await prisma.supportConversation.findUniqueOrThrow({
                where: { id: conversation.id },
              }),
              messages: messages.map(serializeSupportMessage),
              reply: serializeSupportMessage(existing),
            },
          });
        }
      }
      throw error;
    }
    if (!aiMessage) {
      throw new Error("AI message was not created");
    }

    const messages = await listRecentMessages(conversation.id);
    await markConversationReadForUser(conversation.id);

    return NextResponse.json({
      success: true,
      data: {
        conversation: await prisma.supportConversation.findUniqueOrThrow({
          where: { id: conversation.id },
        }),
        messages: messages.map(serializeSupportMessage),
        reply: serializeSupportMessage(aiMessage),
      },
    });
  },
  { requireLegalConsent: true }
);
