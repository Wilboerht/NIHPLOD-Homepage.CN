import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import {
  hasAdvisorAccess,
  loadAdvisorMember,
  readProfileData,
} from "@/lib/advisor-support";

export const dynamic = "force-dynamic";

export const GET = withUserOrOAuthAuth(async (_request: NextRequest, payload) => {
  const user = await loadAdvisorMember(payload.id);
  if (!user || user.status !== "ACTIVE" || !hasAdvisorAccess(user.membershipLevel)) {
    return NextResponse.json(
      { success: false, error: { code: "ADVISOR_UNAVAILABLE", message: "当前账号暂不可使用护肤顾问" } },
      { status: 403 }
    );
  }

  const profile = await prisma.advisorProfile.findUnique({
    where: { userId: user.id },
  });

  return NextResponse.json({
    success: true,
    data: {
      profile: readProfileData(profile?.data),
      lastReportId: profile?.lastReportId ?? null,
      lastPlan: profile?.lastPlan ?? null,
      stageStartedAt: profile?.stageStartedAt?.toISOString() ?? null,
      followUpAt: profile?.followUpAt?.toISOString() ?? null,
      updatedAt: profile?.updatedAt?.toISOString() ?? null,
    },
  });
}, { requireLegalConsent: true });
