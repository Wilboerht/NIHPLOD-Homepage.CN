import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID } from "@/lib/validation";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { getSupportAdminActiveLimit } from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TICK_MS = 5000;

/**
 * 客服工作台 SSE：推送待人工/已接待未读/我的并发，以及当前选中会话的变化。
 * 客户端收到 update 后再拉详情，避免 8s 固定轮询；连接失败自动回退轮询。
 */
export async function GET(request: NextRequest) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!hasAdminPermission(admin, "support:conversations:read")) {
    return new Response("Forbidden", { status: 403 });
  }
  const limited = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (limited) return limited;

  const rawConversationId = request.nextUrl.searchParams.get("conversationId") || "";
  const conversationId = validateCUID(rawConversationId) ? rawConversationId : null;
  const encoder = new TextEncoder();
  let closed = false;
  let ticking = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  const snapshot = async () => {
    const [handoff, activeUnread, myActive, conversation] = await Promise.all([
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, status: SUPPORT_STATUS.HUMAN_REQUESTED },
      }),
      prisma.supportConversation.count({
        where: {
          channel: ADVISOR_CHANNEL,
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
          adminUnreadCount: { gt: 0 },
        },
      }),
      prisma.supportConversation.count({
        where: {
          channel: ADVISOR_CHANNEL,
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
          assignedAdminId: admin.id,
        },
      }),
      conversationId
        ? prisma.supportConversation.findFirst({
            where: { id: conversationId, channel: ADVISOR_CHANNEL },
            select: {
              id: true,
              status: true,
              adminUnreadCount: true,
              lastMessageAt: true,
              lastUserMessageAt: true,
              assignedAdminId: true,
              aiGeneratingAt: true,
              lastClosedAt: true,
            },
          })
        : null,
    ]);
    return {
      counts: { handoff, activeUnread, myActive },
      capacity: { active: myActive, limit: getSupportAdminActiveLimit() },
      conversation: conversation
        ? {
            id: conversation.id,
            status: conversation.status,
            adminUnreadCount: conversation.adminUnreadCount,
            lastMessageAt: conversation.lastMessageAt.toISOString(),
            lastUserMessageAt: conversation.lastUserMessageAt?.toISOString() ?? null,
            assignedAdminId: conversation.assignedAdminId,
            aiGeneratingAt: conversation.aiGeneratingAt?.toISOString() ?? null,
            lastClosedAt: conversation.lastClosedAt?.toISOString() ?? null,
          }
        : null,
      generatedAt: new Date().toISOString(),
    };
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      };
      controller.enqueue(encoder.encode("retry: 5000\n\n"));
      const tick = async () => {
        if (closed || ticking) return;
        ticking = true;
        try {
          send("update", await snapshot());
        } catch (error) {
          apiConsole.warn("[AdminCustomerService] SSE snapshot failed:", error);
          send("stream-error", { message: "temporary unavailable" });
        } finally {
          ticking = false;
        }
      };
      await tick();
      timer = setInterval(() => void tick(), TICK_MS);
      request.signal.addEventListener("abort", () => {
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
