import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { getUtc8DayStart } from "@/lib/timezone";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服统计" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const requestedDays = Number(request.nextUrl.searchParams.get("days") || 7);
    const days = Number.isFinite(requestedDays)
      ? Math.min(90, Math.max(1, Math.floor(requestedDays)))
      : 7;
    const now = new Date();
    const todayStart = getUtc8DayStart(now);
    const start = new Date(todayStart.getTime() - (days - 1) * DAY_MS);
    const range = { gte: start, lte: now };

    const [
      totalConversations,
      closedCount,
      handoffPending,
      activeUnread,
      adminReplies,
      csatAgg,
      csatDistribution,
      replyGroups,
      closeGroups,
      csatGroups,
    ] = await Promise.all([
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, createdAt: range },
      }),
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, lastClosedAt: range },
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
      prisma.supportMessage.count({
        where: {
          senderType: "ADMIN",
          conversation: { channel: ADVISOR_CHANNEL },
          createdAt: range,
        },
      }),
      prisma.supportCsat.aggregate({
        where: {
          conversation: { channel: ADVISOR_CHANNEL },
          createdAt: range,
        },
        _count: true,
        _avg: { rating: true },
      }),
      prisma.supportCsat.groupBy({
        by: ["rating"],
        where: {
          conversation: { channel: ADVISOR_CHANNEL },
          createdAt: range,
        },
        _count: { _all: true },
        orderBy: { rating: "asc" },
      }),
      prisma.supportMessage.groupBy({
        by: ["adminId"],
        where: {
          senderType: "ADMIN",
          adminId: { not: null },
          conversation: { channel: ADVISOR_CHANNEL },
          createdAt: range,
        },
        _count: { _all: true },
      }),
      prisma.supportConversation.groupBy({
        by: ["lastClosedByAdminId"],
        where: {
          channel: ADVISOR_CHANNEL,
          lastClosedByAdminId: { not: null },
          lastClosedAt: range,
        },
        _count: { _all: true },
      }),
      prisma.supportCsat.groupBy({
        by: ["supportAdminId"],
        where: {
          supportAdminId: { not: null },
          conversation: { channel: ADVISOR_CHANNEL },
          createdAt: range,
        },
        _count: { _all: true },
        _avg: { rating: true },
      }),
    ]);

    const agentIds = new Set<string>();
    replyGroups.forEach((row) => row.adminId && agentIds.add(row.adminId));
    closeGroups.forEach((row) => row.lastClosedByAdminId && agentIds.add(row.lastClosedByAdminId));
    csatGroups.forEach((row) => row.supportAdminId && agentIds.add(row.supportAdminId));
    const agents = agentIds.size
      ? await prisma.admin.findMany({
          where: { id: { in: [...agentIds] } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const nameById = new Map(agents.map((row) => [row.id, row.name || row.email]));
    const replyById = new Map(
      replyGroups.map((row) => [row.adminId ?? "", row._count._all])
    );
    const closeById = new Map(
      closeGroups.map((row) => [row.lastClosedByAdminId ?? "", row._count._all])
    );
    const csatById = new Map(
      csatGroups.map((row) => [
        row.supportAdminId ?? "",
        { count: row._count._all, avg: row._avg.rating ?? null },
      ])
    );
    const perAgent = [...agentIds]
      .map((id) => ({
        adminId: id,
        adminName: nameById.get(id) ?? id,
        replies: replyById.get(id) ?? 0,
        closed: closeById.get(id) ?? 0,
        csatCount: csatById.get(id)?.count ?? 0,
        csatAvg: csatById.get(id)?.avg ?? null,
      }))
      .sort((a, b) => b.replies - a.replies)
      .slice(0, 20);

    const csatCount = csatAgg._count;
    return NextResponse.json({
      success: true,
      data: {
        range: {
          days,
          start: start.toISOString(),
          end: now.toISOString(),
        },
        totals: {
          conversations: totalConversations,
          closed: closedCount,
          handoffPending,
          activeUnread,
          adminReplies,
          csatCount,
          csatAvg: csatAgg._avg.rating ?? null,
        },
        csatDistribution: csatDistribution.map((row) => ({
          rating: row.rating,
          count: row._count._all,
        })),
        perAgent,
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] kpi failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取客服统计失败" } },
      { status: 500 }
    );
  }
}
