import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";
import { ADVISOR_CHANNEL, markConversationReadForAdminUpTo } from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  /** 只标记到该消息为止；客户端传入当前界面最后一条消息，避免吞掉未加载的历史未读 */
  upToMessageId: z.string().trim().max(128),
  /** 当前界面已加载的最早消息；只标记 [from, upTo] 范围内消息 */
  fromMessageId: z.string().trim().max(128).optional(),
});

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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const parsedBody = await parseAdminJsonBody<unknown>(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = BodySchema.safeParse(parsedBody.data);
    if (!parsed.success || !validateCUID(parsed.data.upToMessageId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "已读游标无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true, assignedAdminId: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }
    // 共享未读只能由当前接待人或未分配会话的处理者标记已读，避免旁观管理员清空他人未读
    if (conversation.assignedAdminId && conversation.assignedAdminId !== admin.id) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "CONVERSATION_ASSIGNED_OTHER",
            message: "该会话由其他客服接待中，不能标记已读",
          },
        },
        { status: 403 }
      );
    }
    const cursor = await prisma.supportMessage.findFirst({
      where: { id: parsed.data.upToMessageId, conversationId: conversation.id },
      select: { id: true, createdAt: true },
    });
    if (!cursor) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "已读游标不属于该会话" } },
        { status: 400 }
      );
    }
    let fromCursor = cursor;
    if (parsed.data.fromMessageId && validateCUID(parsed.data.fromMessageId)) {
      const fromRow = await prisma.supportMessage.findFirst({
        where: { id: parsed.data.fromMessageId, conversationId: conversation.id },
        select: { id: true, createdAt: true },
      });
      if (!fromRow) {
        return NextResponse.json(
          { success: false, error: { code: "INVALID_PARAMS", message: "已读起点不属于该会话" } },
          { status: 400 }
        );
      }
      fromCursor = fromRow;
    }

    const adminUnreadCount = await markConversationReadForAdminUpTo(
      conversation.id,
      { id: cursor.id, createdAt: cursor.createdAt },
      { adminId: admin.id, from: fromCursor }
    );
    return NextResponse.json({
      success: true,
      data: { adminUnreadCount },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] read failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "标记已读失败，请重试" } },
      { status: 500 }
    );
  }
}
