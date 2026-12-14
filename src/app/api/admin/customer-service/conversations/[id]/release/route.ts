import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { ADVISOR_CHANNEL, SUPPORT_SENDER } from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  releaseSupportConversation,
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
    const exists = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true },
    });
    if (!exists) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const released = await releaseSupportConversation(tx, {
          conversationId: id,
          adminId: admin.id,
        });
        if (!released) throw new Error("release failed");
        const systemMessage = await tx.supportMessage.create({
          data: {
            conversationId: id,
            senderType: SUPPORT_SENDER.SYSTEM,
            content: "正在为您转接其他顾问，请稍候。",
          },
        });
        await tx.supportConversation.update({
          where: { id },
          data: { lastMessageAt: systemMessage.createdAt },
        });
        await createAuditLogTx(tx, {
          action: "advisor_conversation_release",
          targetType: "support_conversation",
          targetId: id,
          detail: { previousStatus: released.previousStatus, status: released.status },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
        return released;
      });

      return NextResponse.json({
        success: true,
        data: {
          status: updated.status,
          assignedAdminId: updated.assignedAdminId,
        },
      });
    } catch (error) {
      if (isSupportStateConflict(error)) {
        return NextResponse.json(
          { success: false, error: { code: "SUPPORT_STATE_CONFLICT", message: error.message } },
          { status: 409 }
        );
      }
      throw error;
    }
  } catch (error) {
    apiConsole.error("[AdminCustomerService] release failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "释放会话失败，请重试" } },
      { status: 500 }
    );
  }
}
