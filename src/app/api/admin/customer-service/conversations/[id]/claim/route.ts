import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  hasAdvisorHumanAccess,
} from "@/lib/advisor-support";
import {
  claimSupportConversation,
  isSupportStateConflict,
  SupportAdminCapacityError,
  SupportQueueOrderError,
} from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: {
        id: true,
        status: true,
        stateVersion: true,
        user: { select: { membershipLevel: true } },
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
            message: "人工专属护肤顾问为钻石卡权益",
          },
        },
        { status: 403 }
      );
    }

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await claimSupportConversation(tx, {
          conversationId: conversation.id,
          adminId: admin.id,
          expectedStateVersion: conversation.stateVersion,
        });
        let lastMessageAt: Date | null = null;
        if (claimed.previousStatus !== "HUMAN_ACTIVE") {
          const systemMessage = await tx.supportMessage.create({
            data: {
              conversationId: conversation.id,
              senderType: SUPPORT_SENDER.SYSTEM,
              content: "人工顾问已接入，正在为您服务。",
            },
          });
          lastMessageAt = systemMessage.createdAt;
          await tx.supportConversation.update({
            where: { id: conversation.id },
            data: { lastMessageAt },
          });
        }
        await createAuditLogTx(tx, {
          action: "advisor_conversation_claim",
          targetType: "support_conversation",
          targetId: conversation.id,
          detail: {
            previousStatus: claimed.previousStatus,
            status: claimed.status,
            lastMessageAt: lastMessageAt?.toISOString() ?? null,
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
        return claimed;
      });

      return NextResponse.json({
        success: true,
        data: {
          status: updated.status,
          assignedAdminId: updated.assignedAdminId,
          assignedAdminAt: updated.assignedAdminAt?.toISOString() ?? null,
        },
      });
    } catch (error) {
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
      throw error;
    }
  } catch (error) {
    apiConsole.error("[AdminCustomerService] claim failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "接管失败，请重试" } },
      { status: 500 }
    );
  }
}
