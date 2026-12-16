/**
 * OAuth 资源端点共享鉴权
 *
 * userinfo（GET/PATCH）、membership 等 Bearer token 保护的资源端点共用的
 * 鉴权骨架：CORS → 限流 → Bearer 提取 → token 验证 → 黑名单 → DPoP 绑定验证。
 * 集中管理避免各端点复制粘贴导致的安全检查遗漏。
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyOAuthAccessToken } from "@/lib/jwt";
import { isTokenBlacklisted } from "@/lib/token-blacklist";
import { getOAuthCorsHeaders } from "@/lib/oauth-cors";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { scheduleSsoEvent } from "@/lib/sso-audit";
import { validateDPoPProof, computeDPoPAth, dpopNonceHeader, getDPoPHtu } from "@/lib/dpop";
import { getIssuer } from "@/lib/oauth-constants";
import { getConsentStatus } from "@/lib/consent-status";
import { oauthRouteRequiresConsent } from "@/lib/consent-route-policy";
import type { OAuthAccessTokenPayload } from "@/types/auth";

export function getResourceMetadataUrl(): string {
  return `${getIssuer()}/.well-known/oauth-protected-resource`;
}

function buildTokenChallenge(scheme: "Bearer" | "DPoP", extra?: string): string {
  const parts = [`resource_metadata="${getResourceMetadataUrl()}"`];
  if (extra) parts.push(extra);
  return `${scheme} ${parts.join(", ")}`;
}

export function buildBearerChallenge(extra?: string): string {
  return buildTokenChallenge("Bearer", extra);
}

export function buildDPoPChallenge(extra?: string): string {
  return buildTokenChallenge("DPoP", extra);
}

/**
 * 响应工厂：统一 no-store + CORS 头。
 * 与 token/revoke 端点一致：资源端点响应含用户数据，不得被缓存。
 */
export type OAuthResJson = (
  body: unknown,
  status?: number,
  extraHeaders?: Record<string, string>
) => NextResponse;

export interface OAuthResourceAuthOk {
  ok: true;
  payload: OAuthAccessTokenPayload;
  ip: string;
  resJson: OAuthResJson;
  /** 当前请求命中的 CORS 白名单头（无 Origin/未命中时为空对象） */
  corsHeaders: Record<string, string>;
  /** 本层是否已执行并通过法务同意校验（供上层鉴权避免重复查库） */
  consentChecked?: boolean;
}

/**
 * 给共享业务核心（与主站会话路由共用，返回裸 NextResponse）补充 OAuth 响应头：
 * CORS 白名单头 + `Cache-Control: no-store`（积分/地址等响应含 PII，不得缓存）。
 * 保留原响应 status/body/content-type。
 */
export async function decorateOAuthResponse(
  response: Response,
  corsHeaders: Record<string, string>
): Promise<NextResponse> {
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  headers.set("Pragma", "no-cache");
  for (const [key, value] of Object.entries(corsHeaders)) {
    headers.set(key, value);
  }
  return new NextResponse(body.byteLength > 0 ? body : null, {
    status: response.status,
    headers,
  });
}

export type OAuthResourceAuthResult = OAuthResourceAuthOk | { ok: false; response: NextResponse };

/**
 * 共享鉴权流程。失败时返回可直接返回给客户端的响应（审计已写入）；
 * 成功时返回 token payload、客户端 IP 与响应工厂。
 *
 * @param method - DPoP proof 校验用的 HTTP 方法（htm 声明，需与实际请求方法一致）
 */
export async function authenticateOAuthResourceRequest(
  request: NextRequest,
  method: string
): Promise<OAuthResourceAuthResult> {
  const ip = getClientIP(request);
  const corsHeaders = await getOAuthCorsHeaders(request);
  const resJson: OAuthResJson = (body, status = 200, extraHeaders) =>
    NextResponse.json(body, {
      status,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...corsHeaders, ...extraHeaders },
    });

  // 限流
  const limitResult = await rateLimit(ip, "oauth-userinfo");
  if (!limitResult.success) {
    return {
      ok: false,
      response: resJson({ error: "rate_limited", error_description: "请求过于频繁" }, 429),
    };
  }

  // RFC 6750 / RFC 9449：Bearer 与 DPoP 使用各自的 Authorization scheme。
  const authHeader = request.headers.get("authorization");
  const authMatch = authHeader?.match(/^(Bearer|DPoP) ([^\s]+)$/i);
  if (!authMatch) {
    return {
      ok: false,
      response: resJson(
        { error: "invalid_token", error_description: "缺少有效的 Authorization header" },
        401,
        { "WWW-Authenticate": buildBearerChallenge('error="invalid_token"') }
      ),
    };
  }

  const authScheme = authMatch[1].toLowerCase();
  const token = authMatch[2];

  // 资源端点不进行 client 认证；audience 与签名由 verifyOAuthAccessToken 校验。
  const payload = await verifyOAuthAccessToken(token);
  if (!payload) {
    scheduleSsoEvent({
      event: "userinfo",
      ip,
      success: false,
      detail: { reason: "invalid_token" },
    });
    return {
      ok: false,
      response: resJson(
        { error: "invalid_token", error_description: "Access token 无效或已过期" },
        401,
        { "WWW-Authenticate": buildBearerChallenge('error="invalid_token"') }
      ),
    };
  }

  const tokenCnf = (payload as Record<string, unknown>).cnf as { jkt?: string } | undefined;
  if (tokenCnf?.jkt && authScheme !== "dpop") {
    return {
      ok: false,
      response: resJson(
        { error: "invalid_token", error_description: "DPoP 绑定 token 必须使用 DPoP scheme" },
        401,
        { "WWW-Authenticate": buildDPoPChallenge('error="invalid_token"') }
      ),
    };
  }
  if (!tokenCnf?.jkt && authScheme === "dpop") {
    return {
      ok: false,
      response: resJson(
        { error: "invalid_token", error_description: "此 token 未绑定 DPoP 密钥" },
        401,
        { "WWW-Authenticate": buildBearerChallenge('error="invalid_token"') }
      ),
    };
  }

  // 检查 access token 黑名单（封禁后 access token 剩余 TTL 内的 token）
  const blacklisted = await isTokenBlacklisted(payload.id);
  if (blacklisted) {
    scheduleSsoEvent({
      event: "userinfo",
      userId: payload.id,
      clientId: payload.client_id,
      ip,
      success: false,
      detail: { reason: "blacklisted", blacklistReason: blacklisted.reason },
    });
    const challenge = tokenCnf?.jkt ? buildDPoPChallenge : buildBearerChallenge;
    return {
      ok: false,
      response: resJson({ error: "account_disabled", error_description: "账户已被限制" }, 403, {
        "WWW-Authenticate": challenge(
          'error="account_disabled", error_description="Account disabled"'
        ),
      }),
    };
  }

  // DPoP 绑定验证：proof 必须绑定实际请求方法、URL 与 access token。
  if (tokenCnf?.jkt) {
    const dpopHeader = request.headers.get("DPoP");
    if (!dpopHeader) {
      return {
        ok: false,
        response: resJson(
          { error: "invalid_dpop_proof", error_description: "此 token 需要 DPoP proof" },
          401,
          { "WWW-Authenticate": buildDPoPChallenge('error="invalid_token"') }
        ),
      };
    }
    const ath = computeDPoPAth(token);
    const htu = getDPoPHtu(request);
    const dpopResult = await validateDPoPProof(
      dpopHeader,
      method,
      htu,
      ath,
      undefined,
      `${payload.client_id}:${payload.id}`
    );
    if (!dpopResult.valid) {
      const errorHeaders: Record<string, string> = {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "WWW-Authenticate": buildDPoPChallenge(
          `error="invalid_token", error_description="${dpopResult.errorDescription}"`
        ),
      };
      if (dpopResult.newNonce) {
        Object.assign(errorHeaders, dpopNonceHeader(dpopResult.newNonce));
      }
      return {
        ok: false,
        response: NextResponse.json(
          { error: dpopResult.error, error_description: dpopResult.errorDescription },
          { status: 401, headers: { ...corsHeaders, ...errorHeaders } }
        ),
      };
    }
    if (dpopResult.jkt !== tokenCnf.jkt) {
      return {
        ok: false,
        response: resJson(
          { error: "invalid_dpop_proof", error_description: "DPoP 密钥与 token 绑定的密钥不匹配" },
          401,
          { "WWW-Authenticate": buildDPoPChallenge('error="invalid_token"') }
        ),
      };
    }
  }

  // 法务同意策略统一在资源鉴权层强制执行（fail-closed），
  // 覆盖直接调用本函数的 userinfo / membership / spent-adjustments 等端点。
  const pathname = request.nextUrl?.pathname;
  let consentChecked = false;
  if (pathname && !isM2mPayload(payload) && oauthRouteRequiresConsent(pathname)) {
    const consent = await getConsentStatus(payload.id);
    if (consent.required) {
      scheduleSsoEvent({
        event: "userinfo",
        userId: payload.id,
        clientId: payload.client_id,
        ip,
        success: false,
        detail: { reason: "legal_consent_required" },
      });
      const base =
        process.env.NEXT_PUBLIC_APP_URL ||
        process.env.NEXT_PUBLIC_BASE_URL ||
        request.nextUrl.origin;
      const consentUrl = new URL("/consent", base);
      consentUrl.searchParams.set("return_to", "/");
      return {
        ok: false,
        response: resJson(
          {
            error: "consent_required",
            error_description: "需要先完成主站隐私政策和服务条款同意",
            consent_uri: consentUrl.toString(),
          },
          403
        ),
      };
    }
    consentChecked = true;
  }

  return { ok: true, payload, ip, resJson, corsHeaders, consentChecked };
}

/**
 * M2M token（client_credentials grant）判定：无用户身份。
 * 优先按显式 client_type claim 识别，兼容旧 token 的 client: 前缀。
 */
export function isM2mPayload(payload: OAuthAccessTokenPayload): boolean {
  return (
    (payload as { client_type?: string }).client_type === "m2m" || payload.id.startsWith("client:")
  );
}
