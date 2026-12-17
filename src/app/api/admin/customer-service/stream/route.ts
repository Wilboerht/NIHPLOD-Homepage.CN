import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID } from "@/lib/validation";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { getSupportAdminActiveLimit } from "@/lib/support-conversation-state";
import { getGlobalSupportSnapshot } from "@/lib/support-conversation-stream-cache";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TICK_MS = 5000;
const REAUTH_INTERVAL_MS = 30_000;
const MAX_CONNECTION_MS = 30 * 60 * 1000;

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
  let activeAdmin = admin;
  let lastVerifiedAt = Date.now();
  let closed = false;
  let ticking = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let connectionTimeout: ReturnType<typeof setTimeout> | null = null;

  const snapshot = async () => {
    const [global, myActive, conversation] = await Promise.all([
      getGlobalSupportSnapshot(),
      prisma.supportConversation.count({
        where: {
          channel: ADVISOR_CHANNEL,
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
          assignedAdminId: activeAdmin.id,
        },
      }),
      conversationId
        ? prisma.supportConversation.findFirst({
            where: { id: conversationId, channel: ADVISOR_CHANNEL },
            select: {
              id: true,
              status: true,
              stateVersion: true,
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
      counts: { ...global, myActive },
      capacity: { active: myActive, limit: getSupportAdminActiveLimit() },
      conversation: conversation
        ? {
            id: conversation.id,
            status: conversation.status,
            stateVersion: conversation.stateVersion,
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
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const closeStream = (event?: "session-expired" | "reconnect") => {
        if (closed) return;
        if (event) send(event, {});
        closed = true;
        if (timer) clearInterval(timer);
        if (connectionTimeout) clearTimeout(connectionTimeout);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      const revalidateConnection = async () => {
        if (Date.now() - lastVerifiedAt < REAUTH_INTERVAL_MS) return true;
        const currentAdmin = await verifyAuth(request);
        if (!currentAdmin || !hasAdminPermission(currentAdmin, "support:conversations:read")) {
          return false;
        }
        activeAdmin = currentAdmin;
        lastVerifiedAt = Date.now();
        return true;
      };
      const tick = async () => {
        if (closed || ticking) return;
        ticking = true;
        try {
          if (!(await revalidateConnection())) {
            closeStream("session-expired");
            return;
          }
          send("update", await snapshot());
        } catch (error) {
          apiConsole.warn("[AdminCustomerService] SSE snapshot failed:", error);
          send("stream-error", { message: "temporary unavailable" });
        } finally {
          ticking = false;
        }
      };
      controller.enqueue(encoder.encode("retry: 5000\n\n"));
      await tick();
      if (closed) return;
      timer = setInterval(() => void tick(), TICK_MS);
      connectionTimeout = setTimeout(() => closeStream("reconnect"), MAX_CONNECTION_MS);
      if (request.signal.aborted) closeStream();
      else request.signal.addEventListener("abort", () => closeStream(), { once: true });
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
      if (connectionTimeout) clearTimeout(connectionTimeout);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, private, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
