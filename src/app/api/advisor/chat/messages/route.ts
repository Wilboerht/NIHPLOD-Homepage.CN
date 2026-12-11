import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { requestAdvisorChat } from "@/lib/advisor-internal";
import {
  ADVISOR_HANDOFF_MESSAGE,
  ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE,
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
import {
  buildSupportChatAttachmentMetadata,
  isValidSupportChatAttachmentId,
  readSupportChatAttachmentRefs,
  type SupportChatAttachmentRef,
} from "@/lib/support-chat-attachments";
import { getSupportChatImageQuota } from "@/lib/support-chat-quota";
import { readSupportChatImageObject } from "@/lib/support-chat-media";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CLIENT_MESSAGE_ID_RE = /^[0-9A-Za-z_-]{8,128}$/;

class AttachmentBindingError extends Error {
  constructor() {
    super("ATTACHMENT_BINDING_FAILED");
    this.name = "AttachmentBindingError";
  }
}

export const GET = withUserOrOAuthAuth(async (request: NextRequest, payload) => {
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
      imageQuota: await getSupportChatImageQuota(user.id),
      history: {
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      },
    },
  });
}, advisorAuthOptions());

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
  const clientMessageId = typeof record.clientMessageId === "string" ? record.clientMessageId : "";
  const attachmentIdRaw = typeof record.attachmentId === "string" ? record.attachmentId.trim() : "";
  const reportSessionId = isSupportReportId(record.reportSessionId) ? record.reportSessionId : null;

  if (attachmentIdRaw && !isValidSupportChatAttachmentId(attachmentIdRaw)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_ATTACHMENT", message: "图片标识无效" } },
      { status: 400 }
    );
  }
  if (content.length > 2000 || (!content && !attachmentIdRaw)) {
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
  const isHumanMode =
    conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
    conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE;

  const duplicateMessage = await prisma.supportMessage.findUnique({
    where: {
      conversationId_clientMessageId: {
        conversationId: conversation.id,
        clientMessageId,
      },
    },
  });
  // 重试时以已落库消息的附件为准，忽略客户端可能传入的其他附件 id。
  const duplicateRefs = duplicateMessage
    ? readSupportChatAttachmentRefs(duplicateMessage.metadata)
    : [];
  const effectiveAttachmentId = duplicateMessage
    ? (duplicateRefs[0]?.attachmentId ?? "")
    : attachmentIdRaw;
  const isImageMessage = Boolean(effectiveAttachmentId);

  const quota = await getSupportChatImageQuota(user.id);
  const aiImageQuotaExhausted =
    isImageMessage && !isHumanMode && !wantsHandoff && quota.remaining <= 0;

  // 人工接待 / 转人工 / 图片额度耗尽转人工：都不进入 AI，不需要 AI 同意。
  if (!isHumanMode && !wantsHandoff && !aiImageQuotaExhausted) {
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
  }

  let pendingAttachment: { id: string; width: number; height: number } | null = null;
  if (isImageMessage && !duplicateMessage) {
    const attachment = await prisma.supportChatAttachment.findUnique({
      where: { id: effectiveAttachmentId },
      select: {
        id: true,
        userId: true,
        uploadedByAdminId: true,
        status: true,
        width: true,
        height: true,
      },
    });
    if (
      !attachment ||
      attachment.userId !== user.id ||
      attachment.status !== "PENDING" ||
      attachment.uploadedByAdminId !== null
    ) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_ATTACHMENT", message: "图片已失效，请重新上传" },
        },
        { status: 409 }
      );
    }
    pendingAttachment = {
      id: attachment.id,
      width: attachment.width,
      height: attachment.height,
    };
  }

  const attachmentRef: SupportChatAttachmentRef | null = pendingAttachment
    ? {
        attachmentId: pendingAttachment.id,
        type: "image",
        width: pendingAttachment.width,
        height: pendingAttachment.height,
      }
    : null;

  let userMessage = duplicateMessage;
  if (!userMessage) {
    try {
      userMessage = await prisma.$transaction(async (tx) => {
        const created = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.USER,
            content: content || "[图片]",
            clientMessageId,
            ...(attachmentRef
              ? { metadata: buildSupportChatAttachmentMetadata([attachmentRef]) }
              : {}),
          },
        });

        if (attachmentRef) {
          const bound = await tx.supportChatAttachment.updateMany({
            where: {
              id: attachmentRef.attachmentId,
              userId: user.id,
              status: "PENDING",
              uploadedByAdminId: null,
            },
            data: { status: "ATTACHED", messageId: created.id },
          });
          if (bound.count === 0) throw new AttachmentBindingError();
        }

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
      if (error instanceof AttachmentBindingError) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ATTACHMENT_CONFLICT", message: "图片已被使用，请重新上传" },
          },
          { status: 409 }
        );
      }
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

  const buildResponseData = async (extra: Record<string, unknown> = {}) => {
    const [messages, current, imageQuota] = await Promise.all([
      listRecentMessages(conversation.id),
      prisma.supportConversation.findUniqueOrThrow({ where: { id: conversation.id } }),
      getSupportChatImageQuota(user.id),
    ]);
    return {
      conversation: current,
      messages: messages.map(serializeSupportMessage),
      imageQuota,
      ...extra,
    };
  };

  /**
   * AI 看图额度耗尽：图片照常发给人工，不再调用 AI。
   * 用条件更新原子抢占 AI_ACTIVE/CLOSED，避免覆盖并发进入的人工接待。
   */
  const handoffForImageQuota = async () => {
    const now = new Date();
    const outcome = await prisma.$transaction(async (tx) => {
      const claimed = await tx.supportConversation.updateMany({
        where: {
          id: conversation.id,
          status: { in: [SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.CLOSED] },
        },
        data: {
          status: SUPPORT_STATUS.HUMAN_REQUESTED,
          handoffRequestedAt: now,
          closedAt: null,
          lastMessageAt: now,
          ...(reportSessionId ? { latestReportId: reportSessionId } : {}),
        },
      });
      if (claimed.count === 0) {
        return {
          created: false,
          updated: await tx.supportConversation.findUniqueOrThrow({
            where: { id: conversation.id },
          }),
        };
      }
      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.SYSTEM,
          content: ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE,
        },
      });
      return {
        created: true,
        updated: await tx.supportConversation.findUniqueOrThrow({
          where: { id: conversation.id },
        }),
      };
    });

    if (outcome.created) {
      notifySupportHandoff({
        conversationId: outcome.updated.id,
        userId: user.id,
        userLabel: user.nickname || user.id,
        membershipLevel: user.membershipLevel,
        handoffAt: outcome.updated.handoffRequestedAt ?? now,
      });
    }
    await markConversationReadForUser(conversation.id);
    return buildResponseData({
      conversation: outcome.updated,
      ...(outcome.created
        ? { handoffRequested: true, aiSkipped: true, aiSkipReason: "AI_IMAGE_QUOTA" }
        : { aiSkipped: true }),
    });
  };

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
    await markConversationReadForUser(conversation.id);
    return NextResponse.json({ success: true, data: await buildResponseData() });
  }

  // 人工接待中：只落用户消息，等待管理员回复，不再调用 AI。
  if (
    current.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
    current.status === SUPPORT_STATUS.HUMAN_ACTIVE
  ) {
    return NextResponse.json({
      success: true,
      data: await buildResponseData({ aiSkipped: true }),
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
    await markConversationReadForUser(conversation.id);
    return NextResponse.json({
      success: true,
      data: await buildResponseData({
        conversation: updated,
        handoffRequested: true,
      }),
    });
  }

  // AI 看图额度耗尽：图片照常发给人工，不再调用 AI。
  if (aiImageQuotaExhausted) {
    return NextResponse.json({ success: true, data: await handoffForImageQuota() });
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
      OR: [{ aiGeneratingAt: null }, { aiGeneratingAt: { lt: new Date(Date.now() - 120000) } }],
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
    // 拿到 AI 锁后二次校验额度：两个并发图片请求可能都看到旧额度，
    // 这里保证同一自然日内不会超过 5 次真正的 AI 看图。
    if (isImageMessage) {
      const latestQuota = await getSupportChatImageQuota(user.id);
      if (latestQuota.remaining <= 0) {
        return NextResponse.json({ success: true, data: await handoffForImageQuota() });
      }
    }

    let imageDataUrl: string | undefined;
    if (isImageMessage && effectiveAttachmentId) {
      const media = await prisma.supportChatAttachment.findUnique({
        where: { id: effectiveAttachmentId },
        select: { objectKey: true, status: true, messageId: true },
      });
      if (!media || media.status !== "ATTACHED" || media.messageId !== userMessage.id) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ADVISOR_IMAGE_UNAVAILABLE", message: "图片读取失败，请重新上传" },
            data: { clientMessageId },
          },
          { status: 502 }
        );
      }
      const file = await readSupportChatImageObject(media.objectKey);
      if (!file) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ADVISOR_IMAGE_UNAVAILABLE", message: "图片读取失败，请重新上传" },
            data: { clientMessageId },
          },
          { status: 502 }
        );
      }
      imageDataUrl = `data:${file.contentType};base64,${file.buffer.toString("base64")}`;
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
        imageDataUrl,
      },
      { timeoutMs: imageDataUrl ? 90000 : 60000 }
    );

    if (!aiResult.ok) {
      const status = aiResult.status === 429 ? 429 : aiResult.status === 503 ? 503 : 502;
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
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: await buildResponseData({ aiSkipped: true, aiConsentRevoked: true }),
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
      await markConversationReadForUser(conversation.id);
      return NextResponse.json({
        success: true,
        data: await buildResponseData({ aiSkipped: true }),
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
              promptVersion: aiResult.data.promptVersion ?? null,
              productContext: aiResult.data.productContext ?? null,
            },
          },
        });
        if (imageDataUrl && effectiveAttachmentId) {
          // 只有成功拿到 AI 回复才消耗每日 AI 看图额度
          await tx.supportChatAttachment.updateMany({
            where: {
              id: effectiveAttachmentId,
              messageId: userMessage.id,
              status: "ATTACHED",
            },
            data: { aiProcessed: true, aiProcessedAt: new Date() },
          });
        }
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
          if (imageDataUrl && effectiveAttachmentId) {
            await prisma.supportChatAttachment
              .updateMany({
                where: { id: effectiveAttachmentId, messageId: userMessage.id },
                data: { aiProcessed: true, aiProcessedAt: new Date() },
              })
              .catch(() => {});
          }
          await markConversationReadForUser(conversation.id);
          return NextResponse.json({
            success: true,
            data: await buildResponseData({ reply: serializeSupportMessage(existing) }),
          });
        }
      }
      throw error;
    }
    if (!aiMessage) {
      throw new Error("AI message was not created");
    }

    await markConversationReadForUser(conversation.id);
    return NextResponse.json({
      success: true,
      data: await buildResponseData({ reply: serializeSupportMessage(aiMessage) }),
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
}, advisorAuthOptions());
