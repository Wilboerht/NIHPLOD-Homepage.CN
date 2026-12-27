import { NextRequest, NextResponse } from "next/server";
import { BODY_LIMITS } from "@/lib/body-limits";
import { readJsonBodyCappedOrDefault } from "@/lib/request-body";
import { z } from "zod";
import { withUserAuth } from "@/lib/auth";
import { getClientIP } from "@/lib/client-ip";
import { getConsentStatus, recordConsent, revokeConsent } from "@/lib/privacy-consent";
import { grantSubsiteConsent, revokeSubsiteConsent } from "@/lib/subsite-consent";
import { createAuditLog } from "@/lib/audit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

export const GET = withUserAuth(async (_request: NextRequest, payload) => {
  try {
    const status = await getConsentStatus(payload.id);
    return NextResponse.json({ success: true, data: status });
  } catch (error) {
    apiConsole.error("[UserConsent] 查询异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

const submitSchema = z.object({
  privacy: z.literal(true),
  terms: z.literal(true),
  marketing: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional(),
});

export const POST = withUserAuth(async (request: NextRequest, payload) => {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const body = await readJsonBodyCappedOrDefault<Record<string, unknown>>(
      request,
      {},
      BODY_LIMITS.authJson
    );
    const parsed = submitSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "CONSENT_REQUIRED", message: "请先阅读并同意隐私政策与服务条款" },
        },
        { status: 400 }
      );
    }

    const ip = getClientIP(request);
    const userAgent = request.headers.get("user-agent");
    const evidence = { source: "consent_api", at: new Date().toISOString() };
    const idempotencyKey = parsed.data.idempotencyKey;

    await recordConsent({
      userId: payload.id,
      document: "PRIVACY",
      channel: "web",
      ip,
      userAgent,
      evidence,
      idempotencyKey: idempotencyKey ? `${idempotencyKey}:privacy` : undefined,
    });
    await recordConsent({
      userId: payload.id,
      document: "TERMS",
      channel: "web",
      ip,
      userAgent,
      evidence,
      idempotencyKey: idempotencyKey ? `${idempotencyKey}:terms` : undefined,
    });

    if (parsed.data.marketing === true) {
      await recordConsent({
        userId: payload.id,
        document: "MARKETING",
        channel: "web",
        ip,
        userAgent,
        evidence,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}:marketing` : undefined,
      });
    } else if (parsed.data.marketing === false) {
      await revokeConsent(payload.id, "MARKETING", null);
    }

    // 主站网页重新同意 PRIVACY/TERMS 后同步子站授予，避免子站停留在撤回状态；
    // 同步失败返回可重试 502（主站已落库，重试幂等），避免单边同意长期不一致。
    const subsiteSynced = await grantSubsiteConsent(payload.id, ["PRIVACY", "TERMS"]).catch(
      (error) => {
        apiConsole.warn("[UserConsent] 子站同意授予同步异常:", error);
        return false;
      }
    );
    if (!subsiteSynced) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "SUBSITE_SYNC_FAILED",
            message: "同意已保存，但数据服务同步失败，请重试",
          },
        },
        { status: 502 }
      );
    }

    const status = await getConsentStatus(payload.id);
    return NextResponse.json({ success: true, data: status });
  } catch (error) {
    apiConsole.error("[UserConsent] 保存异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

export const DELETE = withUserAuth(async (request: NextRequest, payload) => {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const documentParam = new URL(request.url).searchParams.get("document");
    const documents =
      documentParam === "ALL"
        ? (["PRIVACY", "TERMS"] as const)
        : documentParam === "PRIVACY" || documentParam === "TERMS" || documentParam === "MARKETING"
          ? ([documentParam] as const)
          : null;
    if (!documents) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "未知的同意类型" } },
        { status: 400 }
      );
    }

    // 撤回全局生效：同时撤销 web 与各 OAuth 渠道（小程序）的同意
    for (const document of documents) {
      await revokeConsent(payload.id, document, null);
    }
    // 跨端同步：撤回主站法务同意后同步撤销子站隐私/条款授权
    const subsiteSynced = await revokeSubsiteConsent(payload.id, documents);
    void createAuditLog({
      action: "oauth_consent_revoke",
      targetType: "user",
      targetId: payload.id,
      detail: { documents, channel: "web", subsiteSynced },
      actorType: "USER",
      userId: payload.id,
      request,
    });
    if (!subsiteSynced) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "SUBSITE_SYNC_FAILED",
            message: "撤回已登记，但数据服务同步失败，请重试",
          },
        },
        { status: 502 }
      );
    }
    const status = await getConsentStatus(payload.id);
    return NextResponse.json({ success: true, data: status });
  } catch (error) {
    apiConsole.error("[UserConsent] 撤回异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
