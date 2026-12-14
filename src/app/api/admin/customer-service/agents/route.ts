import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { getSupportAdminActiveLimit } from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** 可转接的客服列表（只返回具备会话接待权限且未停用的管理员）。 */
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

    const candidates = await prisma.admin.findMany({
      where: { deletedAt: null, status: "ACTIVE" },
      select: { id: true, name: true, email: true, role: true, permissions: true },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    });
    const agents = candidates.filter((candidate) =>
      hasAdminPermission(
        { role: candidate.role, permissionOverrides: candidate.permissions },
        "support:conversations:write"
      )
    );
    const counts = agents.length
      ? await prisma.supportConversation.groupBy({
          by: ["assignedAdminId"],
          where: {
            channel: ADVISOR_CHANNEL,
            status: SUPPORT_STATUS.HUMAN_ACTIVE,
            assignedAdminId: { in: agents.map((agent) => agent.id) },
          },
          _count: { _all: true },
        })
      : [];
    const countByAdmin = new Map(
      counts.map((row) => [row.assignedAdminId ?? "", row._count._all])
    );
    const limit = getSupportAdminActiveLimit();

    return NextResponse.json({
      success: true,
      data: {
        agents: agents.map((agent) => ({
          id: agent.id,
          name: agent.name || agent.email,
          email: agent.email,
          activeCount: countByAdmin.get(agent.id) ?? 0,
          limit,
        })),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] agents failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取客服列表失败" } },
      { status: 500 }
    );
  }
}
