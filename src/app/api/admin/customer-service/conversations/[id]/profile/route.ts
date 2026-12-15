import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogStrict } from "@/lib/audit";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { ADVISOR_CHANNEL, readProfileData } from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(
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
    if (
      !hasAdminPermission(admin, "support:conversations:read") ||
      !hasAdminPermission(admin, "advisor:profile:read")
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：顾问画像查看" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: {
        id: true,
        userId: true,
        user: {
          select: {
            id: true,
            nickname: true,
            phone: true,
            status: true,
            membershipLevel: true,
            advisorProfile: true,
          },
        },
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const profile = conversation.user.advisorProfile;
    const data = readProfileData(profile?.data);
    try {
      await createAuditLogStrict({
        action: "advisor_profile_view",
        targetType: "user",
        targetId: conversation.userId,
        detail: {
          conversationId: conversation.id,
          fields: Object.keys(data),
        },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "step_up",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
    } catch (error) {
      apiConsole.error("[AdminCustomerService] profile audit failed", error);
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看顾问画像" },
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        user: {
          id: conversation.user.id,
          nickname: conversation.user.nickname,
          status: conversation.user.status,
          membershipLevel: conversation.user.membershipLevel,
        },
        profile: data,
        lastReportId: profile?.lastReportId ?? null,
        lastPlan: profile?.lastPlan ?? null,
        stageStartedAt: profile?.stageStartedAt?.toISOString() ?? null,
        followUpAt: profile?.followUpAt?.toISOString() ?? null,
        updatedAt: profile?.updatedAt?.toISOString() ?? null,
      },
    });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] profile failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取顾问画像失败" } },
      { status: 500 }
    );
  }
}
