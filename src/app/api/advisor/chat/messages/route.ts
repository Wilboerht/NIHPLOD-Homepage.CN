import { NextRequest, NextResponse } from "next/server";
import { BODY_LIMITS } from "@/lib/body-limits";
import { readJsonBodyCappedOrNull } from "@/lib/request-body";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { requestAdvisorChat } from "@/lib/advisor-internal";
import { resolveOwnedReportSessionId } from "@/lib/advisor-report-ownership";
import { sanitizeAdvisorProductCards } from "@/lib/advisor-product-cards";
import {
  advisorAuthOptions,
  buildAdvisorHandoffMessage,
  buildAdvisorHistoryUpTo,
  getAdvisorQueuePosition,
  getOrCreateAdvisorConversation,
  getAdvisorCsatState,
  hasAdvisorAccess,
  hasAdvisorHumanAccess,
  isAdvisorHandoffRequest,
  isSupportReportId,
  listMessagesPage,
  listRecentMessages,
  loadAdvisorMember,
  markConversationReadForUserUpTo,
  markConversationReadForAdminTx,
  mergeProfileData,
  profileJson,
  readProfileData,
  sanitizeProfilePatch,
  serializeSupportMessage,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import {
  ADVISOR_AI_CONSENT_NOTICE,
  ADVISOR_AI_CONSENT_NOTICE_HASH,
  ADVISOR_AI_CONSENT_VERSION,
  hasAdvisorAiConsent,
} from "@/lib/advisor-consent";
import { getAdvisorHumanServiceInfo } from "@/lib/advisor-service-hours";
import { notifySupportHandoff } from "@/lib/support-notify";
import {
  buildSupportChatAttachmentMetadata,
  isValidSupportChatAttachmentId,
  readSupportChatAttachmentRefs,
  type SupportChatAttachmentRef,
} from "@/lib/support-chat-attachments";
import {
  assertSupportChatMessageAllowedTx,
  getSupportChatImageQuota,
  SupportChatLimitError,
  withSupportChatUserLock,
} from "@/lib/support-chat-quota";
import { readSupportChatImageObject } from "@/lib/support-chat-media";
import {
  clearAdvisorHandoffBrief,
  ensureAdvisorHandoffBrief,
} from "@/lib/advisor-handoff-summary";

export const dynamic = "force-dynamic";
export const maxDuration = 150;

const CLIENT_MESSAGE_ID_RE = /^[0-9A-Za-z_-]{8,128}$/;
const MAX_ADVISOR_MESSAGE_LENGTH = 4000;
const AI_LOCK_TTL_MS = 120_000;

async function acquireAdvisorAiLock(conversationId: string): Promise<Date | null> {
  const lockAt = new Date();
  const acquired = await prisma.supportConversation.updateMany({
    where: {
      id: conversationId,
      OR: [
        { aiGeneratingAt: null },
        { aiGeneratingAt: { lt: new Date(Date.now() - AI_LOCK_TTL_MS) } },
      ],
    },
    data: { aiGeneratingAt: lockAt },
  });
  return acquired.count > 0 ? lockAt : null;
}

function autoHandoffOnAiFailure(): boolean {
  return process.env.ADVISOR_CHAT_AUTO_HANDOFF_ON_AI_FAILURE !== "false";
}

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
    storage: "database",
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
  const newestMessage = page.messages[page.messages.length - 1];
  const oldestLoadedMessage = page.messages[0];
  if (conversation.userUnreadCount > 0 && newestMessage) {
    await markConversationReadForUserUpTo(
      conversation.id,
      { id: newestMessage.id, createdAt: newestMessage.createdAt },
      oldestLoadedMessage
        ? {
            from: { id: oldestLoadedMessage.id, createdAt: oldestLoadedMessage.createdAt },
          }
        : {}
    );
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
      csat: await getAdvisorCsatState(conversation),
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

  const humanAdvisorAccess = hasAdvisorHumanAccess(user.membershipLevel);
  const humanService = getAdvisorHumanServiceInfo();

  const limit = await rateLimit(`advisor-chat:${user.id}`, "chat-user");
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "发送过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await readJsonBodyCappedOrNull(request, BODY_LIMITS.defaultJson);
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
  const reportSessionCandidate = isSupportReportId(record.reportSessionId)
    ? record.reportSessionId
    : null;
  const reportSessionId = await resolveOwnedReportSessionId(user.id, reportSessionCandidate);

  if (attachmentIdRaw && !isValidSupportChatAttachmentId(attachmentIdRaw)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_ATTACHMENT", message: "图片标识无效" } },
      { status: 400 }
    );
  }
  if (content.length > MAX_ADVISOR_MESSAGE_LENGTH || (!content && !attachmentIdRaw)) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_CONTENT",
          message: `消息需为 1-${MAX_ADVISOR_MESSAGE_LENGTH} 个字符`,
        },
      },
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
  if (wantsHandoff && !humanAdvisorAccess) {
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
  if (duplicateMessage && duplicateMessage.senderType !== "USER") {
    return NextResponse.json(
      {
        success: false,
        error: { code: "MESSAGE_ID_CONFLICT", message: "消息标识冲突，请重新发送" },
      },
      { status: 409 }
    );
  }
  // 重试时以已落库消息的附件为准，忽略客户端可能传入的其他附件 id。
  const duplicateRefs = duplicateMessage
    ? readSupportChatAttachmentRefs(duplicateMessage.metadata)
    : [];
  const effectiveAttachmentId = duplicateMessage
    ? (duplicateRefs[0]?.attachmentId ?? "")
    : attachmentIdRaw;
  const isImageMessage = Boolean(effectiveAttachmentId);

  const quota = await getSupportChatImageQuota(user.id);
  // 已落库并已有 AI 回复的重复请求（响应丢失重试）应先走幂等重放，不能被额度 429 拦住
  const duplicateHasAiReply = duplicateMessage
    ? await prisma.supportMessage.findFirst({
        where: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.AI,
          inReplyToMessageId: duplicateMessage.id,
        },
        select: { id: true },
      })
    : null;
  const aiImageQuotaExhausted =
    isImageMessage && !isHumanMode && !wantsHandoff && quota.remaining <= 0 && !duplicateHasAiReply;

  if (aiImageQuotaExhausted && !humanAdvisorAccess) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "ADVISOR_AI_IMAGE_QUOTA",
          message: "今日 AI 看图额度已用完；人工专属护肤顾问为钻石卡权益",
        },
        data: { membershipLevel: user.membershipLevel },
      },
      { status: 429 }
    );
  }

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

  const shouldUseAi = !isHumanMode && !wantsHandoff && !aiImageQuotaExhausted;
  let aiLockAt: Date | null = null;
  if (shouldUseAi) {
    aiLockAt = await acquireAdvisorAiLock(conversation.id);
    if (!aiLockAt) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ADVISOR_AI_BUSY", message: "护肤顾问正在回复，请稍候再试" },
        },
        { status: 429 }
      );
    }
  }

  try {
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
        userMessage = await withSupportChatUserLock(user.id, async (tx) => {
          // 容量上限只限制进入 AI 的消息；转人工/人工接待必须始终可送达。
          if (shouldUseAi) {
            await assertSupportChatMessageAllowedTx(tx, {
              conversationId: conversation.id,
            });
          }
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
          // 仅 CLOSED 重开需要改变状态/版本；AI_ACTIVE 或人工状态只更新消息元数据。
          const reopened = await tx.supportConversation.updateMany({
            where: { id: conversation.id, status: SUPPORT_STATUS.CLOSED },
            data: {
              ...baseData,
              status: SUPPORT_STATUS.AI_ACTIVE,
              stateVersion: { increment: 1 },
            },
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
        if (error instanceof SupportChatLimitError) {
          return NextResponse.json(
            {
              success: false,
              error: { code: error.code, message: error.message },
            },
            { status: 429 }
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
      // 只把本次响应实际返回的消息区间标为已读，避免未加载的历史回复被静默清未读
      if (current.userUnreadCount > 0 && messages.length > 0) {
        const newest = messages[messages.length - 1];
        const oldest = messages[0];
        await markConversationReadForUserUpTo(
          conversation.id,
          { id: newest.id, createdAt: newest.createdAt },
          { from: { id: oldest.id, createdAt: oldest.createdAt } }
        );
      }
      const extraData = { ...extra };
      // 禁止分支传入内部 conversation 覆盖安全 DTO（统一以下方为准，避免泄露内部字段）
      delete extraData.conversation;
      const queuePosition =
        current.status === SUPPORT_STATUS.HUMAN_REQUESTED
          ? await getAdvisorQueuePosition(current)
          : null;
      const csat = await getAdvisorCsatState(current);
      return {
        access: {
          allowed: true,
          membershipLevel: user.membershipLevel,
          humanAdvisor: humanAdvisorAccess,
          humanService,
        },
        conversation: {
          id: current.id,
          status: current.status,
          latestReportId: current.latestReportId,
          lastMessageAt: current.lastMessageAt.toISOString(),
          handoffRequestedAt: current.handoffRequestedAt?.toISOString() ?? null,
          queuePosition,
        },
        messages: messages.map(serializeSupportMessage),
        imageQuota,
        csat,
        ...extraData,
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
            stateVersion: { increment: 1 },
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
            content: buildAdvisorHandoffMessage("image", humanService),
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
        await clearAdvisorHandoffBrief(conversation.id);
        notifySupportHandoff({
          conversationId: outcome.updated.id,
          userId: user.id,
          userLabel: user.nickname || user.id,
          membershipLevel: user.membershipLevel,
          handoffAt: outcome.updated.handoffRequestedAt ?? now,
        });
      }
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
    let aiStateVersion = current.stateVersion;

    const handoffForAiFailure = async () => {
      // 人工专属顾问仅钻石卡；银卡/金卡 AI 失败只返回可重试错误，不进入人工队列。
      if (!humanAdvisorAccess) return null;
      if (!autoHandoffOnAiFailure()) return null;
      const now = new Date();
      try {
        const updated = await prisma.$transaction(async (tx) => {
          const next = await transitionSupportConversation(tx, {
            conversationId: conversation.id,
            toStatus: SUPPORT_STATUS.HUMAN_REQUESTED,
            fromStatuses: [SUPPORT_STATUS.AI_ACTIVE],
            expectedStateVersion: aiStateVersion,
            data: {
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
              content: buildAdvisorHandoffMessage("failure", humanService),
            },
          });
          return next;
        });
        await clearAdvisorHandoffBrief(conversation.id);
        notifySupportHandoff({
          conversationId: updated.id,
          userId: user.id,
          userLabel: user.nickname || user.id,
          membershipLevel: user.membershipLevel,
          handoffAt: now,
        });
        return updated;
      } catch (error) {
        if (!isSupportStateConflict(error)) throw error;
        return null;
      }
    };

    const aiAlreadyReplied = await prisma.supportMessage.findFirst({
      where: {
        conversationId: conversation.id,
        senderType: SUPPORT_SENDER.AI,
        inReplyToMessageId: userMessage.id,
      },
      select: { id: true },
    });

    if (aiAlreadyReplied) {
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
      try {
        const updated = await prisma.$transaction(async (tx) => {
          const next = await transitionSupportConversation(tx, {
            conversationId: conversation.id,
            toStatus: SUPPORT_STATUS.HUMAN_REQUESTED,
            fromStatuses: [SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.CLOSED],
            data: {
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
              content: buildAdvisorHandoffMessage("request", humanService),
            },
          });
          return next;
        });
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
          data: await buildResponseData({
            conversation: updated,
            handoffRequested: true,
          }),
        });
      } catch (error) {
        if (!isSupportStateConflict(error)) throw error;
        // 另一个请求已经转人工/管理员已接管：本次不重复写 SYSTEM/通知。
        return NextResponse.json({
          success: true,
          data: await buildResponseData({ handoffRequested: true }),
        });
      }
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
      // 仅当仍处于 CLOSED 时重开，避免覆盖并发进入的人工接待状态。
      const reopened = await prisma.supportConversation.updateMany({
        where: { id: conversation.id, status: SUPPORT_STATUS.CLOSED },
        data: {
          status: SUPPORT_STATUS.AI_ACTIVE,
          closedAt: null,
          stateVersion: { increment: 1 },
        },
      });
      if (reopened.count > 0) {
        current.stateVersion += 1;
        aiStateVersion += 1;
      }
    }

    if (!aiLockAt) {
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
        if (file.buffer.length > 2_000_000) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "ADVISOR_INVALID_IMAGE", message: "图片体积过大，请重新上传" },
              data: { clientMessageId },
            },
            { status: 400 }
          );
        }
        imageDataUrl = `data:${file.contentType};base64,${file.buffer.toString("base64")}`;
      }

      const profile = await prisma.advisorProfile.findUnique({ where: { userId: user.id } });
      const profileData = readProfileData(profile?.data);
      const reportId = reportSessionId ?? current.latestReportId;
      const briefRequestId = userMessage.clientMessageId ?? userMessage.id;
      const briefPromise = ensureAdvisorHandoffBrief(conversation.id, {
        timeoutMs: 4500,
        requestId: briefRequestId,
      }).catch(() => null);
      let briefTimer: ReturnType<typeof setTimeout> | undefined;
      const handoffSummary = await Promise.race([
        briefPromise.finally(() => {
          if (briefTimer) clearTimeout(briefTimer);
        }),
        new Promise<null>((resolve) => {
          briefTimer = setTimeout(() => resolve(null), 2500);
        }),
      ]);
      const aiResult = await requestAdvisorChat(
        {
          userId: user.id,
          requestId: userMessage.clientMessageId ?? userMessage.id,
          messages: await buildAdvisorHistoryUpTo(conversation.id, {
            id: userMessage.id,
            content: userMessage.content,
            createdAt: userMessage.createdAt,
          }),
          profile: profileData,
          reportSessionId: reportId,
          imageDataUrl,
          membershipLevel: user.membershipLevel,
          humanAdvisor: humanAdvisorAccess,
          humanService,
          ...(handoffSummary ? { handoffSummary } : {}),
          serverTime: new Date().toISOString(),
          weekday: humanService.weekday,
        },
        // 主站内部预算需低于 Cloudflare 100s 上限与小程序 99s 超时，避免客户端先中断
        { timeoutMs: imageDataUrl ? 92000 : 90000 }
      );

      if (!aiResult.ok) {
        const failureHandoff = await handoffForAiFailure();
        if (failureHandoff) {
          return NextResponse.json({
            success: true,
            data: await buildResponseData({
              conversation: failureHandoff,
              aiSkipped: true,
              aiFailed: true,
              aiSkipReason: "AI_FAILURE",
            }),
          });
        }
        const upstreamCode = aiResult.code;
        const mapped = (() => {
          if (upstreamCode === "USER_LIMIT") {
            return { status: 429, code: "AI_USER_LIMIT" as const };
          }
          if (upstreamCode === "AI_BUDGET") {
            return { status: 503, code: "ADVISOR_AI_BUDGET" as const };
          }
          if (upstreamCode === "AI_TIMEOUT") {
            return { status: 503, code: "ADVISOR_AI_TIMEOUT" as const };
          }
          if (upstreamCode === "AI_BUSY") {
            return { status: 503, code: "ADVISOR_AI_BUSY" as const };
          }
          if (upstreamCode === "INVALID_IMAGE") {
            return { status: 400, code: "ADVISOR_INVALID_IMAGE" as const };
          }
          if (aiResult.status === 429) return { status: 429, code: "ADVISOR_AI_BUSY" as const };
          if (aiResult.status === 503) return { status: 503, code: "ADVISOR_AI_BUSY" as const };
          return { status: 502, code: "ADVISOR_AI_UNAVAILABLE" as const };
        })();
        return NextResponse.json(
          {
            success: false,
            error: {
              code: mapped.code,
              message: aiResult.message || "护肤顾问暂时无法回复，请稍后重试",
            },
            data: { clientMessageId },
          },
          { status: mapped.status }
        );
      }

      // 生成期间用户撤回了 AI 处理同意（或说明版本升级）：丢弃回复，不落库
      if (!(await hasAdvisorAiConsent(user.id))) {
        return NextResponse.json({
          success: true,
          data: await buildResponseData({ aiSkipped: true, aiConsentRevoked: true }),
        });
      }

      const productCards = sanitizeAdvisorProductCards(aiResult.data.productCards, {
        allowedProductIds: aiResult.data.productContext?.productIds ?? [],
        catalogVersion: aiResult.data.productContext?.catalogVersion ?? null,
      });
      const reply = aiResult.data.reply?.trim();
      if (!reply) {
        const failureHandoff = await handoffForAiFailure();
        if (failureHandoff) {
          return NextResponse.json({
            success: true,
            data: await buildResponseData({
              conversation: failureHandoff,
              aiSkipped: true,
              aiFailed: true,
              aiSkipReason: "AI_FAILURE",
            }),
          });
        }
        return NextResponse.json(
          {
            success: false,
            error: { code: "ADVISOR_AI_EMPTY", message: "护肤顾问暂时无法回复，请稍后重试" },
            data: { clientMessageId },
          },
          { status: 502 }
        );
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
        : aiResult.data.reportExpired
          ? null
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
                reportExpired: Boolean(aiResult.data.reportExpired),
                reportSessionId: aiResult.data.reportUsed
                  ? (aiResult.data.reportSessionId ?? reportId ?? null)
                  : null,
                promptVersion: aiResult.data.promptVersion ?? null,
                productContext: aiResult.data.productContext ?? null,
                productCards: productCards
                  ? (productCards as unknown as Prisma.InputJsonValue)
                  : null,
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
          // 迟到 AI 防护：AI 生成期间用户转人工/管理员关闭/接待/重开后，
          // stateVersion 已变化，整个事务回滚，不写 AI 消息/画像/额度。
          await transitionSupportConversation(tx, {
            conversationId: conversation.id,
            toStatus: SUPPORT_STATUS.AI_ACTIVE,
            fromStatuses: [SUPPORT_STATUS.AI_ACTIVE],
            expectedStateVersion: aiStateVersion,
            data: {
              lastMessageAt: created.createdAt,
              latestReportId: nextReportId,
            },
          });
          if (process.env.ADVISOR_AI_MARK_ADMIN_READ !== "false") {
            // AI 已处理的消息不再计入客服待处理，避免未读角标被 AI 会话淹没。
            await markConversationReadForAdminTx(tx, conversation.id);
          }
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
              followUpAt:
                followUpAt && !Number.isNaN(followUpAt.getTime()) ? followUpAt : undefined,
            },
            update: {
              data: profileJson(mergedData),
              version: { increment: 1 },
              // 显式写入 null：报告过期/不可用时清除历史关联，避免下一轮继续引用旧报告
              lastReportId: nextReportId,
              lastPlan: lastPlan ?? undefined,
              stageStartedAt:
                stageStartedAt && !Number.isNaN(stageStartedAt.getTime())
                  ? stageStartedAt
                  : undefined,
              followUpAt:
                followUpAt && !Number.isNaN(followUpAt.getTime()) ? followUpAt : undefined,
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
            return NextResponse.json({
              success: true,
              data: await buildResponseData({ reply: serializeSupportMessage(existing) }),
            });
          }
        }
        if (isSupportStateConflict(error)) {
          return NextResponse.json({
            success: true,
            data: await buildResponseData({ aiSkipped: true }),
          });
        }
        throw error;
      }
      if (!aiMessage) {
        throw new Error("AI message was not created");
      }
      return NextResponse.json({
        success: true,
        data: await buildResponseData({ reply: serializeSupportMessage(aiMessage) }),
      });
    } finally {
      // AI 错误处理在内部 try 完成；生成锁统一由外层 finally 释放。
    }
  } finally {
    // 仅释放本次持有的生成锁（若已被 TTL 回收并被其他请求接管则不误释放）
    if (aiLockAt) {
      await prisma.supportConversation
        .updateMany({
          where: { id: conversation.id, aiGeneratingAt: aiLockAt },
          data: { aiGeneratingAt: null },
        })
        .catch(() => {});
    }
  }
}, advisorAuthOptions());
