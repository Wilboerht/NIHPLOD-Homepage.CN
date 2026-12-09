import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  action: z.enum(["close", "resume_ai"]),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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
    const limited = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const parsed = BodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "操作参数无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true, status: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const now = new Date();
    const closing = parsed.data.action === "close";
    const nextStatus = closing ? SUPPORT_STATUS.CLOSED : SUPPORT_STATUS.AI_ACTIVE;
    const systemContent = closing
      ? "人工顾问已结束本次会话。您可以继续留言，或再次点击转人工。"
      : "已恢复 AI 顾问，继续为您服务。";

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.supportConversation.update({
        where: { id: conversation.id },
        data: {
          status: nextStatus,
          closedAt: closing ? now : null,
          handoffRequestedAt: null,
          lastMessageAt: now,
          userUnreadCount: { increment: 1 },
        },
      });
      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderType: SUPPORT_SENDER.SYSTEM,
          content: systemContent,
        },
      });
      return next;
    });

    return NextResponse.json({
      success: true,
      data: {
        status: updated.status,
        closedAt: updated.closedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] patch failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "操作失败，请重试" } },
      { status: 500 }
    );
  }
}
