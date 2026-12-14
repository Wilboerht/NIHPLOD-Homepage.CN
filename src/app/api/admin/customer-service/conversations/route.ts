import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { maskPhone } from "@/lib/mask-phone";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { getAdvisorHumanServiceInfo } from "@/lib/advisor-service-hours";
import { getSupportAdminActiveLimit } from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(["all", SUPPORT_STATUS.AI_ACTIVE, SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE, SUPPORT_STATUS.CLOSED])
    .default("all"),
  unread: z.enum(["all", "unread"]).default("all"),
  assigned: z.enum(["all", "me", "unassigned"]).default("all"),
  /** waiting=等待最久优先；recent=最近活跃优先 */
  sort: z.enum(["waiting", "recent"]).default("waiting"),
  tag: z.string().trim().max(20).optional(),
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
    const limited = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const { searchParams } = new URL(request.url);
    const params = QuerySchema.parse({
      page: searchParams.get("page") || "1",
      pageSize: searchParams.get("pageSize") || "20",
      status: searchParams.get("status") || "all",
      unread: searchParams.get("unread") || "all",
      assigned: searchParams.get("assigned") || "all",
      sort: searchParams.get("sort") || "waiting",
      tag: searchParams.get("tag") || undefined,
      search: searchParams.get("search") || undefined,
    });

    const searchTerm = params.search?.trim() ?? "";
    const phoneQuery = searchTerm.replace(/[\s-]/g, "");
    const phoneFilter =
      /^\d{4,11}$/.test(phoneQuery)
        ? phoneQuery.length === 11
          ? { equals: phoneQuery }
          : { endsWith: phoneQuery }
        : null;
    const unreadScope =
      params.status === "all" ||
      params.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
      params.status === SUPPORT_STATUS.HUMAN_ACTIVE
        ? {
            status: {
              in: [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE],
            },
          }
        : {};
    const where = {
      channel: ADVISOR_CHANNEL,
      ...(params.status !== "all" ? { status: params.status } : {}),
      ...(params.unread === "unread"
        ? { adminUnreadCount: { gt: 0 }, ...unreadScope }
        : {}),
      ...(params.assigned === "me"
        ? { assignedAdminId: admin.id }
        : params.assigned === "unassigned"
          ? { assignedAdminId: null }
          : {}),
      ...(params.tag ? { tags: { has: params.tag } } : {}),
      ...(searchTerm
        ? {
            OR: [
              {
                user: {
                  OR: [
                    { nickname: { contains: searchTerm, mode: "insensitive" as const } },
                    { id: { equals: searchTerm } },
                    ...(phoneFilter ? [{ phone: phoneFilter }] : []),
                  ],
                },
              },
              {
                messages: {
                  some: {
                    content: { contains: searchTerm, mode: "insensitive" as const },
                  },
                },
              },
            ],
          }
        : {}),
    };
    const orderBy =
      params.sort === "recent"
        ? [
            { handoffRequestedAt: { sort: "desc" as const, nulls: "last" as const } },
            { adminUnreadCount: "desc" as const },
            { lastMessageAt: "desc" as const },
          ]
        : [
            // 待人工默认最老优先，与严格 FIFO 抢占规则保持一致
            { handoffRequestedAt: { sort: "asc" as const, nulls: "last" as const } },
            { adminUnreadCount: "desc" as const },
            { lastMessageAt: "desc" as const },
          ];

    const [total, rows, humanUnreadCount, handoffCount, activeUnreadCount, myActiveCount] =
      await Promise.all([
        prisma.supportConversation.count({ where }),
        prisma.supportConversation.findMany({
          where,
          orderBy,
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
          where: {
            channel: ADVISOR_CHANNEL,
            adminUnreadCount: { gt: 0 },
            status: { in: [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE] },
          },
        }),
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
      ]);

    const assignedIds = [
      ...new Set(
        rows
          .map((row) => row.assignedAdminId)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      ),
    ];
    const assignedAdmins = assignedIds.length
      ? await prisma.admin.findMany({
          where: { id: { in: assignedIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const assignedNameById = new Map(
      assignedAdmins.map((row) => [row.id, row.name || row.email])
    );

    return NextResponse.json({
      success: true,
      data: {
        items: rows.map((row) => {
          const waitingSince =
            row.status === SUPPORT_STATUS.HUMAN_REQUESTED && row.handoffRequestedAt
              ? row.handoffRequestedAt
              : row.status === SUPPORT_STATUS.HUMAN_ACTIVE
                ? row.lastUserMessageAt
                : null;
          return {
            id: row.id,
            status: row.status,
            adminUnreadCount: row.adminUnreadCount,
            handoffRequestedAt: row.handoffRequestedAt?.toISOString() ?? null,
            lastMessageAt: row.lastMessageAt.toISOString(),
            lastUserMessageAt: row.lastUserMessageAt?.toISOString() ?? null,
            tags: row.tags,
            waitingSince: waitingSince?.toISOString() ?? null,
            latestReportId: row.latestReportId,
            assignedAdminId: row.assignedAdminId,
            assignedAdminName: row.assignedAdminId
              ? (assignedNameById.get(row.assignedAdminId) ?? null)
              : null,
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
          };
        }),
        pagination: {
          page: params.page,
          pageSize: params.pageSize,
          total,
          totalPages: Math.ceil(total / params.pageSize),
        },
        counts: {
          unread: humanUnreadCount,
          handoff: handoffCount,
          activeUnread: activeUnreadCount,
        },
        capacity: {
          active: myActiveCount,
          limit: getSupportAdminActiveLimit(),
        },
        service: getAdvisorHumanServiceInfo(),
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
