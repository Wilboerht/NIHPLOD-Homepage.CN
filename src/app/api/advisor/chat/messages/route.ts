import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { requestAdvisorChat } from "@/lib/advisor-internal";
import {
  ADVISOR_HANDOFF_MESSAGE,
  advisorAuthOptions,
  buildAdvisorHistory,
  getOrCreateAdvisorConversation,
  hasAdvisorAccess,
  isAdvisorHandoffRequest,
  isSupportReportId,
  listMessagesPage,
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
  ADVISOR_AI_CONSENT_NOTICE_HASH,
  ADVISOR_AI_CONSENT_VERSION,
  hasAdvisorAiConsent,
} from "@/lib/advisor-consent";
import { notifySupportHandoff } from "@/lib/support-notify";

export const dynamic = "force-dynamic";

const CLIENT_MESSAGE_ID_RE = /^[0-9A-Za-z_-]{8,128}$/;

export const GET = withUserOrOAuthAuth(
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
    const beforeId = request.nextUrl.searchParams.get("before") || null;
    const limitRaw = Number(request.nextUrl.searchParams.get("limit") || 30);
    const page = await listMessagesPage(conversation.id, {
      beforeId: beforeId && isSupportReportId(beforeId) ? beforeId : null,
      limit: Number.isFinite(limitRaw) ? limitRaw : 30,
    });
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
        messages: page.messages.map(serializeSupportMessage),
        history: {
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        },
      },
    });
  },
  advisorAuthOptions()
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
          data: { membershipLevel: user.membershipLevel },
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
    const conversation = await getOrCreateAdvisorConversation(user.id);
    // 人工接待中的消息不进入 AI 处理，无需 AI 同意；仅 AI 模式（含重新开始会话）拦截
    const isHumanMode =
      conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE;
    if (!isHumanMode && !wantsHandoff && !(await hasAdvisorAiConsent(user.id))) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_AI_CONSENT_REQUIRED",
            message: "请先阅读并同意护肤顾问 AI 处理说明",
            notice: ADVISOR_AI_CONSENT_NOTICE,
            version: ADVISOR_AI_CONSENT_VERSION,
            noticeHash: ADVISOR_AI_CONSENT_NOTICE_HASH,
          },
        },
        { status: 403 }
      );
    }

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
          const baseData = {
            closedAt: null,
            lastMessageAt: created.createdAt,
            lastUserMessageAt: created.createdAt,
            adminUnreadCount: { increment: 1 },
            ...(reportSessionId ? { latestReportId: reportSessionId } : {}),
          };
          // 条件更新：仅 AI_ACTIVE/CLOSED 时回到 AI_ACTIVE，避免覆盖并发进入的人工接待状态
          const reopened = await tx.supportConversation.updateMany({
            where: {
              id: conversation.id,
              status: { in: [SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.CLOSED] },
            },
            data: { ...baseData, status: SUPPORT_STATUS.AI_ACTIVE },
          });
          if (reopened.count === 0) {
            await tx.supportConversation.update({
              where: { id: conversation.id },
              data: baseData,
            });
          }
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
            noticeHash: ADVISOR_AI_CONSENT_NOTICE_HASH,
          },
        },
        { status: 403 }
      );
    }

    if (current.status === SUPPORT_STATUS.CLOSED) {
      // 仅当仍处于 CLOSED 时重开，避免覆盖并发进入的人工接待状态
      await prisma.supportConversation.updateMany({
        where: { id: conversation.id, status: SUPPORT_STATUS.CLOSED },
        data: { status: SUPPORT_STATUS.AI_ACTIVE, closedAt: null },
      });
    }

    // 会话级 AI 生成锁：客户端超时重试或多端并发时避免重复调用 AI（TTL 120s 防死锁）
    const aiLockAt = new Date();
    const aiLock = await prisma.supportConversation.updateMany({
      where: {
        id: conversation.id,
        OR: [
          { aiGeneratingAt: null },
          { aiGeneratingAt: { lt: new Date(Date.now() - 120000) } },
        ],
      },
      data: { aiGeneratingAt: aiLockAt },
    });
    if (aiLock.count === 0) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ADVISOR_AI_BUSY", message: "护肤顾问正在回复，请稍候" },
          data: { clientMessageId },
        },
        { status: 429 }
      );
    }

    try {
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

    // 生成期间用户撤回了 AI 处理同意（或说明版本升级）：丢弃回复，不落库
    if (!(await hasAdvisorAiConsent(user.id))) {
      const messages = await listRecentMessages(conversation.id);
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: {
          conversation: await prisma.supportConversation.findUniqueOrThrow({
            where: { id: conversation.id },
          }),
          messages: messages.map(serializeSupportMessage),
          aiSkipped: true,
          aiConsentRevoked: true,
        },
      });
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
    } finally {
      // 仅释放本次持有的生成锁（若已被 TTL 回收并被其他请求接管则不误释放）
      await prisma.supportConversation
        .updateMany({
          where: { id: conversation.id, aiGeneratingAt: aiLockAt },
          data: { aiGeneratingAt: null },
        })
        .catch(() => {});
    }
  },
  advisorAuthOptions()
);
