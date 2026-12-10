import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { maskPhone } from "@/lib/mask-phone";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(["all", SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE, SUPPORT_STATUS.CLOSED])
    .default("all"),
  unread: z.enum(["all", "unread"]).default("all"),
  search: z.string().max(100).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话查看" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (limited) return limited;

    const { searchParams } = new URL(request.url);
    const params = QuerySchema.parse({
      page: searchParams.get("page") || "1",
      pageSize: searchParams.get("pageSize") || "20",
      status: searchParams.get("status") || "all",
      unread: searchParams.get("unread") || "all",
      search: searchParams.get("search") || undefined,
    });

    const searchTerm = params.search?.trim() ?? "";
    // 手机号搜索：支持完整号码或后 4-11 位（过短片段不做手机号匹配，避免大范围枚举）
    const phoneQuery = searchTerm.replace(/[\s-]/g, "");
    const phoneFilter =
      /^\d{4,11}$/.test(phoneQuery)
        ? phoneQuery.length === 11
          ? { equals: phoneQuery }
          : { endsWith: phoneQuery }
        : null;
    const where = {
      channel: ADVISOR_CHANNEL,
      ...(params.status !== "all" ? { status: params.status } : {}),
      ...(params.unread === "unread" ? { adminUnreadCount: { gt: 0 } } : {}),
      ...(searchTerm
        ? {
            user: {
              OR: [
                { nickname: { contains: searchTerm, mode: "insensitive" as const } },
                { id: { equals: searchTerm } },
                ...(phoneFilter ? [{ phone: phoneFilter }] : []),
              ],
            },
          }
        : {}),
    };

    const [total, rows, unreadCount, handoffCount] = await Promise.all([
      prisma.supportConversation.count({ where }),
      prisma.supportConversation.findMany({
        where,
        orderBy: [
          { handoffRequestedAt: { sort: "desc", nulls: "last" } },
          { adminUnreadCount: "desc" },
          { lastMessageAt: "desc" },
        ],
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        include: {
          user: {
            select: {
              id: true,
              nickname: true,
              avatar: true,
              phone: true,
              status: true,
              membershipLevel: true,
            },
          },
          messages: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { senderType: true, content: true, createdAt: true },
          },
        },
      }),
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, adminUnreadCount: { gt: 0 } },
      }),
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, status: SUPPORT_STATUS.HUMAN_REQUESTED },
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: rows.map((row) => ({
          id: row.id,
          status: row.status,
          adminUnreadCount: row.adminUnreadCount,
          handoffRequestedAt: row.handoffRequestedAt?.toISOString() ?? null,
          lastMessageAt: row.lastMessageAt.toISOString(),
          latestReportId: row.latestReportId,
          assignedAdminId: row.assignedAdminId,
          user: {
            ...row.user,
            phone: maskPhone(row.user.phone),
          },
          lastMessage: row.messages[0]
            ? {
                senderType: row.messages[0].senderType,
                content: row.messages[0].content.slice(0, 80),
                createdAt: row.messages[0].createdAt.toISOString(),
              }
            : null,
        })),
        pagination: {
          page: params.page,
          pageSize: params.pageSize,
          total,
          totalPages: Math.ceil(total / params.pageSize),
        },
        counts: { unread: unreadCount, handoff: handoffCount },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] list failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取客服会话失败" } },
      { status: 500 }
    );
  }
}
