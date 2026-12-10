import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { EMAIL_FOLDERS } from "@/lib/email/folders";
import { emailAccountAccessWhere } from "@/lib/email/access";
import { resolveThreadRoot } from "@/lib/email/threads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const QuerySchema = z.object({
  accountId: z.string().trim().max(64).optional(),
  folder: z.enum(EMAIL_FOLDERS).default("INBOX"),
  unread: z.enum(["0", "1"]).default("0"),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export async function GET(request: NextRequest) {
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

    const { searchParams } = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      accountId: searchParams.get("accountId") || undefined,
      folder: searchParams.get("folder") || "INBOX",
      unread: searchParams.get("unread") || "0",
      search: searchParams.get("search") || undefined,
      page: searchParams.get("page") || "1",
      pageSize: searchParams.get("pageSize") || "20",
    });
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "查询参数错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    const query = parsed.data;

    const where = {
      ...emailAccountAccessWhere(admin.role),
      folder: query.folder,
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(query.folder === "INBOX" ? { isOutbound: false } : {}),
      ...(query.unread === "1" ? { isRead: false } : {}),
      ...(query.search
        ? {
            OR: [
              { subject: { contains: query.search, mode: "insensitive" as const } },
              { fromAddress: { contains: query.search, mode: "insensitive" as const } },
              { fromName: { contains: query.search, mode: "insensitive" as const } },
              { textBody: { contains: query.search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    const [total, items, unreadTotal] = await Promise.all([
      prisma.emailMessage.count({ where }),
      prisma.emailMessage.findMany({
        where,
        orderBy: { receivedAt: "desc" },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          accountId: true,
          subject: true,
          fromName: true,
          fromAddress: true,
          snippet: true,
          messageId: true,
          inReplyTo: true,
          references: true,
          receivedAt: true,
          isRead: true,
          isStarred: true,
          isOutbound: true,
          metadata: true,
          account: { select: { address: true } },
          _count: { select: { attachments: true } },
        },
      }),
      prisma.emailMessage.count({
        where: {
          ...emailAccountAccessWhere(admin.role),
          folder: "INBOX",
          isOutbound: false,
          isRead: false,
          ...(query.accountId ? { accountId: query.accountId } : {}),
        },
      }),
    ]);

    return NextResponse.json(
      {
        success: true,
        data: {
          items: items.map((item) => ({
            id: item.id,
            accountId: item.accountId,
            accountAddress: item.account.address,
            subject: item.subject,
            fromName: item.fromName,
            fromAddress: item.fromAddress,
            snippet: item.snippet,
            receivedAt: item.receivedAt.toISOString(),
            isRead: item.isRead,
            isStarred: item.isStarred,
            isOutbound: item.isOutbound,
            isBounce: Boolean((item.metadata as { bounce?: unknown } | null)?.bounce),
            threadId: resolveThreadRoot(item),
            attachmentCount: item._count.attachments,
          })),
          pagination: { page: query.page, pageSize: query.pageSize, total },
          unreadTotal,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 邮件列表查询失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
