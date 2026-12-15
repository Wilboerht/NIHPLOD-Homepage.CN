import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import {
  ADVISOR_CHANNEL,
  hasAdvisorHumanAccess,
  markConversationReadForAdminTx,
  markConversationReadForAdminUpToTx,
  SUPPORT_SENDER,
} from "@/lib/advisor-support";
import {
  claimSupportConversation,
  isSupportStateConflict,
  SupportAdminCapacityError,
  SupportQueueOrderError,
} from "@/lib/support-conversation-state";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { buildAdminProductCards } from "@/lib/advisor-admin-product-cards";
import { notifyAdvisorHumanReply } from "@/lib/support-reply-notify";
import { runAfterResponse } from "@/lib/alert-notify";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";
import {
  buildSupportChatAttachmentMetadata,
  isValidSupportChatAttachmentId,
  serializeSupportChatAttachments,
} from "@/lib/support-chat-attachments";

export const dynamic = "force-dynamic";

const BodySchema = z
  .object({
    content: z.string().trim().max(2000).optional().default(""),
    attachmentId: z.string().trim().max(64).optional(),
    productIds: z.array(z.string().trim().max(64)).max(3).optional().default([]),
    clientMessageId: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z_-]{8,128}$/)
      .optional(),
    /** 客户端当前已看到的最新消息；只把该游标之前标为已读 */
    readUpToMessageId: z.string().trim().max(128).optional(),
  })
  .refine(
    (value) =>
      Boolean(value.content) ||
      Boolean(value.attachmentId) ||
      (value.productIds?.length ?? 0) > 0,
    {
      message: "回复内容、图片或产品卡片至少填写一项",
    }
  );

class AttachmentBindingError extends Error {
  constructor() {
    super("ATTACHMENT_BINDING_FAILED");
    this.name = "AttachmentBindingError";
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话回复" } },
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
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: "回复内容需为 1-2000 个字符或附一张图片" },
        },
        { status: 400 }
      );
    }

    const { content, attachmentId, productIds, clientMessageId, readUpToMessageId } =
      parsed.data;
    const uniqueProductIds = [...new Set(productIds)].slice(0, 3);
    if (uniqueProductIds.some((id) => !validateCUID(id))) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PRODUCT", message: "产品卡片标识无效" } },
        { status: 400 }
      );
    }
    if (attachmentId && !isValidSupportChatAttachmentId(attachmentId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ATTACHMENT", message: "图片标识无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: {
        id: true,
        status: true,
        userId: true,
        stateVersion: true,
        assignedAdminId: true,
        assignedAdminAt: true,
        user: {
          select: { membershipLevel: true },
        },
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }
    if (!hasAdvisorHumanAccess(conversation.user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_HUMAN_MEMBER_REQUIRED",
            message: "人工专属护肤顾问为钻石卡权益；请让用户继续使用 AI 顾问",
          },
        },
        { status: 403 }
      );
    }

    let readCursor: { id: string; createdAt: Date } | null = null;
    if (readUpToMessageId) {
      if (!validateCUID(readUpToMessageId)) {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_PARAMS", message: "已读游标无效" } },
          { status: 400 }
        );
      }
      const cursorRow = await prisma.supportMessage.findFirst({
        where: { id: readUpToMessageId, conversationId: conversation.id },
        select: { id: true, createdAt: true },
      });
      if (!cursorRow) {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_PARAMS", message: "已读游标不属于该会话" } },
          { status: 400 }
        );
      }
      readCursor = cursorRow;
    }

    // 管理端重试/网络超时幂等：同一 clientMessageId 只落一条 ADMIN 消息。
    if (clientMessageId) {
      const existing = await prisma.supportMessage.findUnique({
        where: {
          conversationId_clientMessageId: {
            conversationId: conversation.id,
            clientMessageId,
          },
        },
      });
      if (
        existing &&
        (existing.senderType !== SUPPORT_SENDER.ADMIN || existing.adminId !== admin.id)
      ) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "MESSAGE_ID_CONFLICT", message: "消息标识冲突，请重新发送" },
          },
          { status: 409 }
        );
      }
      if (existing) {
        return NextResponse.json({
          success: true,
          data: {
            message: {
              id: existing.id,
              senderType: existing.senderType,
              adminId: existing.adminId,
              content: existing.content,
              metadata: existing.metadata ?? null,
              attachments: serializeSupportChatAttachments(existing.metadata),
              createdAt: existing.createdAt.toISOString(),
            },
          },
        });
      }
    }

    const productCards =
      uniqueProductIds.length > 0
        ? await buildAdminProductCards(uniqueProductIds)
        : null;
    if (uniqueProductIds.length > 0 && !productCards) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PRODUCT", message: "产品不存在或未上架，无法发送卡片" },
        },
        { status: 400 }
      );
    }

    let attachment: {
      id: string;
      width: number;
      height: number;
    } | null = null;
    if (attachmentId) {
      const record = await prisma.supportChatAttachment.findUnique({
        where: { id: attachmentId },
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
        !record ||
        record.userId !== conversation.userId ||
        record.uploadedByAdminId !== admin.id ||
        record.status !== "PENDING"
      ) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "INVALID_ATTACHMENT", message: "图片已失效，请重新上传" },
          },
          { status: 409 }
        );
      }
      attachment = { id: record.id, width: record.width, height: record.height };
    }

    const attachmentRef = attachment
      ? {
          attachmentId: attachment.id,
          type: "image" as const,
          width: attachment.width,
          height: attachment.height,
        }
      : null;

    const metadata = {
      ...(attachmentRef ? buildSupportChatAttachmentMetadata([attachmentRef]) : {}),
      ...(productCards ? { productCards } : {}),
    };
    const now = new Date();
    let message;
    try {
      message = await prisma.$transaction(async (tx) => {
        // 接待抢占：同一会话同一时刻只允许一个客服回复。
        // 已被其他客服占用且未过 lease 时返回 409，避免双回复。
        await claimSupportConversation(tx, {
          conversationId: conversation.id,
          adminId: admin.id,
          expectedStateVersion: conversation.stateVersion,
          now,
        });

        const created = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.ADMIN,
            adminId: admin.id,
            content: content || (attachmentRef ? "[图片]" : "为您推荐以下产品。"),
            ...(clientMessageId ? { clientMessageId } : {}),
            ...(Object.keys(metadata).length > 0
              ? { metadata: metadata as Prisma.InputJsonObject }
              : {}),
          },
        });

        if (attachmentRef) {
          const bound = await tx.supportChatAttachment.updateMany({
            where: {
              id: attachmentRef.attachmentId,
              userId: conversation.userId,
              uploadedByAdminId: admin.id,
              status: "PENDING",
            },
            data: { status: "ATTACHED", messageId: created.id },
          });
          if (bound.count === 0) throw new AttachmentBindingError();
        }

        await tx.supportConversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: created.createdAt,
            lastAdminMessageAt: created.createdAt,
            userUnreadCount: { increment: 1 },
          },
        });
        // 有游标时只标记到客户端已看到的消息；旧客户端回退为“截至当前”。
        if (readCursor) {
          await markConversationReadForAdminUpToTx(tx, conversation.id, readCursor);
        } else {
          await markConversationReadForAdminTx(tx, conversation.id, now);
        }
        await createAuditLogTx(tx, {
          action: "advisor_conversation_reply",
          targetType: "support_conversation",
          targetId: conversation.id,
          detail: {
            messageId: created.id,
            contentLength: created.content.length,
            hasAttachment: Boolean(attachmentRef),
            attachmentId: attachmentRef?.attachmentId ?? null,
            readUpToMessageId: readCursor?.id ?? null,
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
      if (error instanceof SupportAdminCapacityError) {
        return NextResponse.json(
          {
            success: false,
            error: { code: error.code, message: error.message, limit: error.limit },
          },
          { status: 409 }
        );
      }
      if (error instanceof SupportQueueOrderError) {
        return NextResponse.json(
          { success: false, error: { code: error.code, message: error.message } },
          { status: 409 }
        );
      }
      if (isSupportStateConflict(error)) {
        return NextResponse.json(
          { success: false, error: { code: "SUPPORT_STATE_CONFLICT", message: error.message } },
          { status: 409 }
        );
      }
      if (
        clientMessageId &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const existing = await prisma.supportMessage.findUnique({
          where: {
            conversationId_clientMessageId: {
              conversationId: conversation.id,
              clientMessageId,
            },
          },
        });
        if (existing && existing.senderType === SUPPORT_SENDER.ADMIN && existing.adminId === admin.id) {
          return NextResponse.json({
            success: true,
            data: {
              message: {
                id: existing.id,
                senderType: existing.senderType,
                adminId: existing.adminId,
                content: existing.content,
                metadata: existing.metadata ?? null,
                attachments: serializeSupportChatAttachments(existing.metadata),
                createdAt: existing.createdAt.toISOString(),
              },
            },
          });
        }
      }
      throw error;
    }

    runAfterResponse(
      () =>
        notifyAdvisorHumanReply({
          conversationId: conversation.id,
          userId: conversation.userId,
          replyPreview: message.content,
          adminName: admin.name || null,
          occurredAt: message.createdAt,
        }).then(() => undefined),
      "SupportReplyNotify"
    );

    return NextResponse.json({
      success: true,
      data: {
        message: {
          id: message.id,
          senderType: message.senderType,
          adminId: message.adminId,
          content: message.content,
          metadata: message.metadata ?? null,
          attachments: serializeSupportChatAttachments(message.metadata),
          createdAt: message.createdAt.toISOString(),
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] reply failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "回复失败，请重试" } },
      { status: 500 }
    );
  }
}
