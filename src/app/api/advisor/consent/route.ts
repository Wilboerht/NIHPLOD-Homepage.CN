import { NextRequest, NextResponse } from "next/server";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { createAuditLog } from "@/lib/audit";
import { getClientIP } from "@/lib/client-ip";
import {
  ADVISOR_AI_CONSENT_NOTICE,
  ADVISOR_AI_CONSENT_NOTICE_HASH,
  ADVISOR_AI_CONSENT_VERSION,
  getAdvisorAiConsent,
  recordAdvisorAiConsent,
  revokeAdvisorAiConsent,
} from "@/lib/advisor-consent";
import { advisorAuthOptions, hasAdvisorAccess, loadAdvisorMember } from "@/lib/advisor-support";

export const dynamic = "force-dynamic";

/** 查询 AI 处理同意状态（撤回法律同意后仍需可读，故 requireLegalConsent=false） */
export const GET = withUserOrOAuthAuth(
  async (_request: NextRequest, payload) => {
    const consent = await getAdvisorAiConsent(payload.id);
    const granted = consent?.version === ADVISOR_AI_CONSENT_VERSION;
    return NextResponse.json({
      success: true,
      data: {
        required: !granted,
        granted,
        version: ADVISOR_AI_CONSENT_VERSION,
        noticeHash: ADVISOR_AI_CONSENT_NOTICE_HASH,
        grantedAt: granted ? consent?.grantedAt.toISOString() ?? null : null,
        notice: ADVISOR_AI_CONSENT_NOTICE,
      },
    });
  },
  { ...advisorAuthOptions(), requireLegalConsent: false }
);

export const POST = withUserOrOAuthAuth(
  async (request: NextRequest, payload) => {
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

    // 版本校验：客户端必须同意其实际阅读过的说明版本（旧客户端可省略）
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    const providedVersion =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>).version
        : undefined;
    const providedNoticeHash =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>).noticeHash
        : undefined;
    const versionChanged =
      typeof providedVersion === "string" && providedVersion !== ADVISOR_AI_CONSENT_VERSION;
    // 内容 hash 校验：客户端阅读的说明文本必须与服务端当前一致（旧客户端可省略）
    const noticeChanged =
      typeof providedNoticeHash === "string" &&
      providedNoticeHash !== ADVISOR_AI_CONSENT_NOTICE_HASH;
    if (versionChanged || noticeChanged) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_AI_CONSENT_VERSION_CHANGED",
            message: "AI 处理说明已更新，请重新阅读后再同意",
            notice: ADVISOR_AI_CONSENT_NOTICE,
            version: ADVISOR_AI_CONSENT_VERSION,
            noticeHash: ADVISOR_AI_CONSENT_NOTICE_HASH,
          },
        },
        { status: 409 }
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
  advisorAuthOptions()
);

export const DELETE = withUserOrOAuthAuth(
  async (request: NextRequest, payload) => {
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

    const limit = await rateLimit(`advisor-consent-revoke:${user.id}`, "default", {
      maxRequests: 10,
      windowMs: 60 * 1000,
    });
    if (!limit.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    await revokeAdvisorAiConsent(user.id);

    void createAuditLog({
      action: "advisor_ai_consent_revoked",
      targetType: "user",
      targetId: user.id,
      detail: { version: ADVISOR_AI_CONSENT_VERSION },
      actorType: "USER",
      userId: user.id,
      request,
    });

    return NextResponse.json({ success: true, data: { revoked: true } });
  },
  // 撤回同意本身不能被“未同意”状态拦截
  { ...advisorAuthOptions(), requireLegalConsent: false }
);
