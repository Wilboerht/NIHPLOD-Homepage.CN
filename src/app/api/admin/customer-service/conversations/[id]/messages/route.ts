import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { ADVISOR_CHANNEL, SUPPORT_SENDER, SUPPORT_STATUS } from "@/lib/advisor-support";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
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
  })
  .refine((value) => Boolean(value.content) || Boolean(value.attachmentId), {
    message: "回复内容或图片至少填写一项",
  });

class AttachmentBindingError extends Error {
  constructor() {
    super("ATTACHMENT_BINDING_FAILED");
    this.name = "AttachmentBindingError";
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    const limited = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const parsed = BodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: "回复内容需为 1-2000 个字符或附一张图片" },
        },
        { status: 400 }
      );
    }

    const { content, attachmentId } = parsed.data;
    if (attachmentId && !isValidSupportChatAttachmentId(attachmentId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ATTACHMENT", message: "图片标识无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true, status: true, userId: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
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

    const now = new Date();
    let message;
    try {
      message = await prisma.$transaction(async (tx) => {
        const created = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.ADMIN,
            adminId: admin.id,
            content: content || "[图片]",
            ...(attachmentRef
              ? { metadata: buildSupportChatAttachmentMetadata([attachmentRef]) }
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
            status: SUPPORT_STATUS.HUMAN_ACTIVE,
            closedAt: null,
            handoffRequestedAt: null,
            assignedAdminId: admin.id,
            lastMessageAt: created.createdAt,
            lastAdminMessageAt: created.createdAt,
            userUnreadCount: { increment: 1 },
            adminUnreadCount: 0,
          },
        });
        await tx.supportMessage.updateMany({
          where: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.USER,
            readByAdminAt: null,
          },
          data: { readByAdminAt: now },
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
      throw error;
    }

    void createAuditLog({
      action: "advisor_conversation_reply",
      targetType: "support_conversation",
      targetId: conversation.id,
      detail: {
        messageId: message.id,
        contentLength: message.content.length,
        hasAttachment: Boolean(attachmentRef),
        attachmentId: attachmentRef?.attachmentId ?? null,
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
