import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { canAccessEmailAccount } from "@/lib/email/access";
import { resolveThreadRoot } from "@/lib/email/threads";
import { auditEmailRead } from "@/lib/email/read-audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件服务查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const limited = await checkAdminRateLimit(request, "email:read", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const current = await prisma.emailMessage.findUnique({
      where: { id },
      select: {
        id: true,
        accountId: true,
        messageId: true,
        inReplyTo: true,
        references: true,
        account: { select: { address: true, allowedRoles: true } },
      },
    });
    if (!current) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, current.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权查看该邮箱邮件" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const root = resolveThreadRoot(current);
    const messages = await prisma.emailMessage.findMany({
      where: {
        accountId: current.accountId,
        ...(root
          ? {
              OR: [
                { id: current.id },
                { messageId: root },
                { inReplyTo: root },
                { references: { contains: root } },
              ],
            }
          : { id: current.id }),
      },
      orderBy: { receivedAt: "asc" },
      take: 50,
      select: {
        id: true,
        folder: true,
        subject: true,
        fromName: true,
        fromAddress: true,
        snippet: true,
        receivedAt: true,
        isRead: true,
        isOutbound: true,
        _count: { select: { attachments: true } },
      },
    });

    try {
      await auditEmailRead({
        admin,
        request,
        action: "email_message_view",
        targetId: current.id,
        targetLabel: current.messageId || current.id,
        detail: { thread: true, messageCount: messages.length },
      });
    } catch (error) {
      apiConsole.error("[AdminEmail] 邮件会话读取审计失败:", error);
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看邮件会话" },
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          threadId: root,
          accountAddress: current.account.address,
          items: messages.map((message) => ({
            id: message.id,
            folder: message.folder,
            subject: message.subject,
            fromName: message.fromName,
            fromAddress: message.fromAddress,
            snippet: message.snippet,
            receivedAt: message.receivedAt.toISOString(),
            isRead: message.isRead,
            isOutbound: message.isOutbound,
            attachmentCount: message._count.attachments,
            isCurrent: message.id === current.id,
          })),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 查询邮件会话失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
