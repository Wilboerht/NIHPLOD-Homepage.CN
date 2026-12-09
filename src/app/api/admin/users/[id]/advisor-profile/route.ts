import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { ADVISOR_AI_CONSENT_VERSION } from "@/lib/advisor-consent";
import { readProfileData } from "@/lib/advisor-support";

type RouteContext = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

const AUDIT_WINDOW_MS = 5 * 60 * 1000;

export async function GET(request: NextRequest, context: RouteContext) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    if (
      !hasAdminPermission(admin, "users:read") ||
      !hasAdminPermission(admin, "advisor:profile:read")
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：顾问画像查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const { id } = await context.params;
    if (!validateCUID(id)) return invalidIdResponse();

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    const [profile, consent] = await Promise.all([
      prisma.advisorProfile.findUnique({ where: { userId: id } }),
      prisma.advisorAiConsent.findUnique({ where: { userId: id } }),
    ]);
    const profileData = readProfileData(profile?.data);

    try {
      const recentView = await prisma.auditLog.findFirst({
        where: {
          action: "advisor_profile_view",
          targetType: "user",
          targetId: id,
          adminId: admin.id,
          createdAt: { gte: new Date(Date.now() - AUDIT_WINDOW_MS) },
        },
        select: { id: true },
      });
      if (!recentView) {
        await createAuditLogStrict({
          action: "advisor_profile_view",
          targetType: "user",
          targetId: id,
          detail: {
            source: "user-detail",
            fields: Object.keys(profileData),
          },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
      }
    } catch (error) {
      apiConsole.error("[AdminUserAdvisorProfile] audit failed", error);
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
        profile: profileData,
        lastReportId: profile?.lastReportId ?? null,
        lastPlan: profile?.lastPlan ?? null,
        stageStartedAt: profile?.stageStartedAt?.toISOString() ?? null,
        followUpAt: profile?.followUpAt?.toISOString() ?? null,
        updatedAt: profile?.updatedAt?.toISOString() ?? null,
        version: profile?.version ?? 0,
        consent: {
          granted: consent?.version === ADVISOR_AI_CONSENT_VERSION,
          version: consent?.version ?? null,
          grantedAt: consent?.grantedAt.toISOString() ?? null,
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminUserAdvisorProfile] failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "获取顾问画像失败" } },
      { status: 500 }
    );
  }
}
