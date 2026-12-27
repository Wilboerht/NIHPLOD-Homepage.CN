import { NextRequest, NextResponse } from "next/server";
import {
  canonicalizeQuery,
  checkAndRecordNonce,
  hashRequestBody,
  isProjectAllowed,
  isTimestampValid,
  verifyInternalApiSignature,
} from "@/lib/internal-api";
import { recordConsent, revokeConsent } from "@/lib/privacy-consent";
import { apiConsole } from "@/lib/logger";
import { readInternalApiBody } from "@/lib/request-body";
import { prisma } from "@/lib/prisma";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { recordSsoEvent } from "@/lib/sso-audit";

export const dynamic = "force-dynamic";

const PATH = "/api/internal/user-consent/sync";
const ALLOWED_PROJECTS = ["advisor"] as const;
const USER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SCOPE_TO_DOCUMENT: Record<string, "PRIVACY" | "TERMS"> = {
  privacy: "PRIVACY",
  terms: "TERMS",
};

/**
 * 内部接口：测肤子站同步法律同意授予/撤回（HMAC 签名，不依赖用户 access token）。
 * 供子站即时同步失败后的持久化队列重试使用，避免用户改密/撤权后两边状态永久不一致。
 * 仅写主站本地同意证据，不反向回调子站，避免同步环路。
 */
export async function POST(request: NextRequest) {
  const ip = getClientIP(request);
  const limited = await rateLimit(`internal-user-consent-sync-${ip}`, "default", {
    maxRequests: 60,
    windowMs: 60 * 1000,
  });
  if (!limited.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
      { status: 429 }
    );
  }
  const key = request.headers.get("x-internal-api-key");
  const signature = request.headers.get("x-internal-api-signature");
  const timestampHeader = request.headers.get("x-internal-api-timestamp");
  const nonce = request.headers.get("x-internal-api-nonce");
  if (!key || !signature || !timestampHeader || !nonce) {
    return NextResponse.json(
      { success: false, error: { code: "MISSING_AUTH", message: "缺少鉴权头" } },
      { status: 401 }
    );
  }
  const timestamp = parseInt(timestampHeader, 10);
  if (Number.isNaN(timestamp) || !isTimestampValid(timestamp)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_TIMESTAMP", message: "请求时间戳无效或已过期" } },
      { status: 401 }
    );
  }

  const bodyText = await readInternalApiBody(request);
  const config = verifyInternalApiSignature(
    key,
    signature,
    "POST",
    PATH,
    timestamp,
    nonce,
    await hashRequestBody(bodyText),
    { query: canonicalizeQuery(new URL(request.url).search) }
  );
  if (!config) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "签名验证失败" } },
      { status: 401 }
    );
  }
  if (!isProjectAllowed(config, ALLOWED_PROJECTS)) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN_PROJECT", message: "该密钥无权访问此端点" } },
      { status: 403 }
    );
  }
  if (!(await checkAndRecordNonce(nonce))) {
    return NextResponse.json(
      { success: false, error: { code: "REPLAY_ATTACK", message: "重复的请求 nonce" } },
      { status: 401 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(bodyText) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_JSON", message: "请求体不是合法 JSON" } },
      { status: 400 }
    );
  }
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  const action = body.action === "grant" || body.action === "revoke" ? body.action : null;
  const rawScopes = Array.isArray(body.scopes) ? body.scopes : [];
  const documents = [
    ...new Set(
      rawScopes
        .filter((scope): scope is string => typeof scope === "string")
        .map((scope) => SCOPE_TO_DOCUMENT[scope])
        .filter((doc): doc is "PRIVACY" | "TERMS" => Boolean(doc))
    ),
  ];
  if (!USER_ID_RE.test(userId) || !action || documents.length === 0) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_PARAMS", message: "参数错误" } },
      { status: 400 }
    );
  }

  try {
    // 仅对存在且 ACTIVE 的用户落库；注销/禁用用户视为无需同步（正常返回避免子站队列无意义重试）
    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (!target || target.status !== "ACTIVE") {
      return NextResponse.json({
        success: true,
        data: { userId, action, documents, skipped: "user_inactive" },
      });
    }
    for (const document of documents) {
      if (action === "grant") {
        await recordConsent({
          userId,
          document,
          channel: "skin-sync",
          evidence: { source: "skin_consent_sync", at: new Date().toISOString() },
        });
      } else {
        await revokeConsent(userId, document, null);
      }
    }
    await recordSsoEvent({
      event: "consent",
      userId,
      success: true,
      detail: {
        channel: "skin_internal_sync",
        action,
        documents,
      },
    }).catch(() => undefined);
    return NextResponse.json({ success: true, data: { userId, action, documents } });
  } catch (error) {
    apiConsole.error("[InternalUserConsentSync] 同步失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
