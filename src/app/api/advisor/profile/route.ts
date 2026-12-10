import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import {
  advisorAuthOptions,
  hasAdvisorAccess,
  loadAdvisorMember,
  readProfileData,
} from "@/lib/advisor-support";

export const dynamic = "force-dynamic";

export const GET = withUserOrOAuthAuth(async (_request: NextRequest, payload) => {
  const user = await loadAdvisorMember(payload.id);
  if (!user || user.status !== "ACTIVE") {
    return NextResponse.json(
      {
        success: false,
        error: { code: "ACCOUNT_UNAVAILABLE", message: "当前账号不可用，请联系客服" },
      },
      { status: 403 }
    );
  }
  if (!hasAdvisorAccess(user.membershipLevel)) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "ADVISOR_MEMBERSHIP_REQUIRED",
          message: "银卡及以上会员可使用专属护肤顾问",
        },
        data: { membershipLevel: user.membershipLevel },
      },
      { status: 403 }
    );
  }

  const limit = await rateLimit(`advisor-profile:${user.id}`, "default", {
    maxRequests: 60,
    windowMs: 60 * 1000,
  });
  if (!limit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试" } },
      { status: 429 }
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
}, advisorAuthOptions());
