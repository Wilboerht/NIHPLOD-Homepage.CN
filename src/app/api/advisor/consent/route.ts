import { NextRequest, NextResponse } from "next/server";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { createAuditLog } from "@/lib/audit";
import { getClientIP } from "@/lib/client-ip";
import {
  ADVISOR_AI_CONSENT_NOTICE,
  ADVISOR_AI_CONSENT_VERSION,
  recordAdvisorAiConsent,
} from "@/lib/advisor-consent";
import { hasAdvisorAccess, loadAdvisorMember } from "@/lib/advisor-support";

export const dynamic = "force-dynamic";

export const POST = withUserOrOAuthAuth(
  async (request: NextRequest, payload) => {
    const user = await loadAdvisorMember(payload.id);
    if (!user || user.status !== "ACTIVE" || !hasAdvisorAccess(user.membershipLevel)) {
      return NextResponse.json(
        { success: false, error: { code: "ADVISOR_UNAVAILABLE", message: "当前账号暂不可使用护肤顾问" } },
        { status: 403 }
      );
    }

    const limit = await rateLimit(`advisor-consent:${user.id}`, "default", {
      maxRequests: 10,
      windowMs: 60 * 1000,
    });
    if (!limit.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    let ip: string | null = null;
    try {
      ip = getClientIP(request);
    } catch {
      ip = null;
    }

    const consent = await recordAdvisorAiConsent({
      userId: user.id,
      ip,
      userAgent: request.headers.get("user-agent"),
    });

    void createAuditLog({
      action: "advisor_ai_consent_granted",
      targetType: "user",
      targetId: user.id,
      detail: { version: ADVISOR_AI_CONSENT_VERSION },
      actorType: "USER",
      userId: user.id,
      request,
    });

    return NextResponse.json({
      success: true,
      data: {
        version: consent.version,
        grantedAt: consent.grantedAt.toISOString(),
        notice: ADVISOR_AI_CONSENT_NOTICE,
      },
    });
  },
  { requireLegalConsent: true }
);
