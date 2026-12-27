/**
 * OAuth 2.0 Token 端点
 * POST /api/oauth/token
 *
 * 支持 grant_type:
 * - authorization_code: 授权码兑换 Access Token + Refresh Token + ID Token
 * - refresh_token: 刷新 Access Token
 *
 * 安全特性:
 * - PKCE code_verifier 校验
 * - 授权码一次性使用（原子化消费）
 * - client_secret 认证（bcrypt）
 * - client_secret_basic（Authorization: Basic ...）
 * - Refresh Token 原子化轮换（复用 atomicallyRotateRefreshToken）
 * - CORS：仅允许已注册 redirect_uri 的 origin
 */
import { LRUCache } from "lru-cache";
import { NextRequest, NextResponse } from "next/server";
import { getOAuthCorsHeaders } from "@/lib/oauth-cors";
import { normalizeMembershipLevel } from "@/lib/membership";
import { getClientCredentials } from "@/lib/oauth-client-auth";
import { verifyOAuthClientSecret } from "@/lib/oauth-client";
import {
  consumeAuthorizationCode,
  findUsedAuthorizationCode,
  hashCode,
  verifyPKCE,
} from "@/lib/oauth-code";
import {
  signOAuthAccessToken,
  signIdToken,
  signRefreshToken,
  verifyRefreshToken,
  getExpiresInFromToken,
  computeAtHash,
  type IdTokenClaims,
} from "@/lib/jwt";
import {
  atomicallyRotateRefreshToken,
  extractDeviceInfo,
  saveRefreshToken,
} from "@/lib/auth-security";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { normalizeRateLimitIdentifier } from "@/lib/client-ip";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  isBodyTooLargeError,
  payloadTooLargeResponse,
  readFormDataBody,
  readJsonBody,
} from "@/lib/request-body";
import { scheduleSsoEvent } from "@/lib/sso-audit";
import {
  enqueueBackchannelLogoutNotifications,
  scheduleBackchannelRedelivery,
} from "@/lib/backchannel-logout";
import { isTokenBlacklisted } from "@/lib/token-blacklist";
import { recordLoginAttempt } from "@/lib/auth-security";
import { maskPhone } from "@/lib/mask-phone";
import { prisma } from "@/lib/prisma";
import { OIDC_IMPLICIT_SCOPES } from "@/lib/oauth-constants";
import { getConsentStatus } from "@/lib/privacy-consent";
import { resolveSsoAvatar } from "@/lib/default-avatar";
import { validateDPoPProof, dpopNonceHeader, getDPoPHtu, getDpopNonce } from "@/lib/dpop";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** Access Token 默认有效期（秒）：8 小时，client 可自定义覆盖 */
const DEFAULT_ACCESS_TOKEN_EXPIRES_IN = 28800;

/** 同一 user+client 的活跃 OAuthSession 上限（参照 MAX_REFRESH_TOKEN_DEVICES 模式） */
const MAX_OAUTH_SESSIONS_PER_CLIENT = 10;

/**
 * 授权码首次消费时间的进程内记录（key 为 code 的 SHA-256 hash）。
 * 用于重放处理时区分"良性重试"（客户端超时重试/双击）与真实重放攻击，
 * 详见 authorization_code 分支的良性重试判定注释。
 * 多实例部署不共享，跨实例重试以首次换取创建的 OAuthSession.createdAt 兜底。
 */
const recentCodeConsumptions = new LRUCache<string, number>({ max: 5000, ttl: 60 * 1000 });

function legalConsentErrorPayload(request: NextRequest) {
  const base =
    process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_BASE_URL || request.nextUrl.origin;
  const consentUrl = new URL("/consent", base);
  consentUrl.searchParams.set("return_to", "/");
  return {
    error: "invalid_grant",
    error_description: "需要先完成主站隐私政策和服务条款同意",
    consent_uri: consentUrl.toString(),
  };
}

/** 良性重试判定窗口：距首次消费 ≤ 10 秒 */
const CODE_BENIGN_RETRY_WINDOW_MS = 10 * 1000;

export async function POST(request: NextRequest) {
  const corsHeaders = await getOAuthCorsHeaders(request);
  const resJson = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
    NextResponse.json(body, {
      status,
      // RFC 6749 §5.1：token 端点响应不得被缓存
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...corsHeaders, ...extraHeaders },
    });

  try {
    const ip = getClientIP(request);

    // 限流（未认证阶段）：仅 IP 级，必须在读取 body 之前执行，避免超大请求体
    // 先被完整缓冲进内存。client 级桶在认证成功后计数（见下文）。
    const limitResult = await rateLimit(ip, "oauth-token");
    if (!limitResult.success) {
      return resJson({ error: "rate_limited", error_description: "请求过于频繁" }, 429);
    }

    // 读取 body（有硬上限；Content-Length 由 middleware 预检，chunked 由此兜底）
    const contentType = request.headers.get("content-type") || "";
    let body: Record<string, string>;

    try {
      if (contentType.includes("application/json")) {
        body = await readJsonBody<Record<string, string>>(request, BODY_LIMITS.oauthJson);
      } else {
        const formData = await readFormDataBody(request, BODY_LIMITS.oauthJson);
        body = {};
        formData.forEach((v, k) => {
          body[k] = v.toString();
        });
      }
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      return resJson({ error: "invalid_request", error_description: "请求体格式错误" }, 400);
    }

    const grant_type = body.grant_type;
    const { client_id, client_secret, conflict } = getClientCredentials(request, body);

    if (conflict) {
      return resJson(
        { error: "invalid_client", error_description: "不允许同时使用多种客户端认证方式" },
        400
      );
    }

    if (!client_id) {
      return resJson({ error: "invalid_client", error_description: "缺少 client_id" }, 401);
    }

    // 验证 client（Public Client 可不传 client_secret）
    const verifyResult = await verifyOAuthClientSecret(client_id, client_secret, {
      allowPublic: true,
    });
    if (!verifyResult.client) {
      const reason = verifyResult.reason;
      scheduleSsoEvent({
        event: "token",
        clientId: client_id,
        ip,
        success: false,
        detail: { grant_type, reason: reason },
      });
      if (reason === "disabled") {
        return resJson({ error: "unauthorized_client", error_description: "Client 已被停用" }, 401);
      }
      return resJson({ error: "invalid_client", error_description: "Client 认证失败" }, 401);
    }
    const client = verifyResult.client;

    // 限流（已认证阶段）：client 级桶仅对认证成功的请求计数。
    // 攻击者无法通过 client 认证，也就无法消耗受害 client 的配额；
    // 合法 client 的全局流量仍受此桶塑形（60 次/分钟）。
    // Public Client 无 secret，任何人都能冒充其 client_id；桶必须绑定来源 IP，
    // 否则攻击者可耗尽受害 client 的配额。
    const clientBucket = client.isPublic
      ? `client:${client_id}:${normalizeRateLimitIdentifier(ip)}`
      : `client:${client_id}`;
    const clientLimitResult = await rateLimit(clientBucket, "oauth-token");
    if (!clientLimitResult.success) {
      return resJson({ error: "rate_limited", error_description: "子项目请求过于频繁" }, 429);
    }

    // Confidential Client 必须提供 client_secret
    if (!client.isPublic && !client_secret) {
      scheduleSsoEvent({
        event: "token",
        clientId: client_id,
        clientName: client.name,
        ip,
        success: false,
        detail: { grant_type, reason: "missing_client_secret" },
      });
      return resJson(
        {
          error: "invalid_client",
          error_description: "Confidential Client 必须提供 client_secret",
        },
        401
      );
    }

    // === grant_type: authorization_code ===
    if (grant_type === "authorization_code") {
      const code = body.code;
      const code_verifier = body.code_verifier;

      if (!code) {
        return resJson(
          { error: "invalid_grant", error_description: "缺少 authorization code" },
          400
        );
      }

      // 先查后消费（防燃烧 DoS）：code 未消费且未过期时，先完成
      // client_id / redirect_uri / PKCE 校验，全部通过后才原子化标记消费。
      // 无凭证攻击者（仅持有 code、无 verifier/redirect_uri）无法让合法用户的
      // code 提前作废；校验失败返回 400 时 code 保持未消费状态。
      const pendingCode = await prisma.oAuthAuthorizationCode.findUnique({
        where: { code: hashCode(code) },
      });

      let codeData: Awaited<ReturnType<typeof consumeAuthorizationCode>> = null;
      if (pendingCode && !pendingCode.used && pendingCode.expiresAt > new Date()) {
        // 校验 client_id 与授权码一致（消费前）
        if (pendingCode.clientId !== client_id) {
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "client_id_mismatch", expected: pendingCode.clientId },
          });
          return resJson({ error: "invalid_grant", error_description: "Client ID 不匹配" }, 400);
        }

        // RFC 6749 §4.1.3: token 端点必须校验 redirect_uri 与授权请求一致（消费前）
        const redirect_uri = body.redirect_uri;
        if (!redirect_uri) {
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "missing_redirect_uri" },
          });
          return resJson({ error: "invalid_grant", error_description: "缺少 redirect_uri" }, 400);
        }
        if (redirect_uri !== pendingCode.redirectUri) {
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: {
              grant_type,
              reason: "redirect_uri_mismatch",
              expected: pendingCode.redirectUri,
              got: redirect_uri,
            },
          });
          return resJson(
            { error: "invalid_grant", error_description: "redirect_uri 与授权请求不一致" },
            400
          );
        }

        // PKCE 校验（强制，消费前）
        if (!pendingCode.codeChallenge) {
          return resJson(
            {
              error: "invalid_grant",
              error_description: "Authorization code was issued without PKCE",
            },
            400
          );
        }
        if (!code_verifier) {
          // 燃烧行为检测：持有 code 但无 verifier 的请求是典型燃烧/探测特征，记审计
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "missing_code_verifier" },
          });
          return resJson(
            { error: "invalid_grant", error_description: "Missing code_verifier" },
            400
          );
        }
        if (
          !verifyPKCE(
            code_verifier,
            pendingCode.codeChallenge,
            pendingCode.codeChallengeMethod || "S256"
          )
        ) {
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "pkce_failed" },
          });
          return resJson(
            { error: "invalid_grant", error_description: "Invalid code_verifier" },
            400
          );
        }

        // 凭证校验全部通过 → 原子化消费（并发下失败说明刚被消费，落入下方重放检测）
        const preConsumeConsent = await getConsentStatus(pendingCode.userId);
        if (preConsumeConsent.required) {
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "legal_consent_required" },
          });
          return resJson(legalConsentErrorPayload(request), 400);
        }

        codeData = await consumeAuthorizationCode(code);
        if (codeData) {
          // 记录首次消费时间，供重放时的良性重试判定使用
          recentCodeConsumptions.set(hashCode(code), Date.now());
        } else {
          // 竞态：查询与消费之间被并发请求消费。记录审计便于区分燃烧与并发重试，
          // 随后按重放检测流程处理（含良性重试判定）
          scheduleSsoEvent({
            event: "token",
            userId: pendingCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "code_consume_race" },
          });
        }
      }

      if (!codeData) {
        // code 不存在 / 已使用 / 已过期 / 并发下刚被消费
        // RFC 9700 §4.5：授权码重放（code 已使用）时，撤销该 code 签发出的所有 token
        const usedCode = await findUsedAuthorizationCode(code);
        if (usedCode) {
          // 良性重试判定（缓解误杀，不削弱真实重放防护）：
          // 客户端超时自动重试/双击会在首次消费后极短时间内，由同一 client
          // 携带同一 PKCE verifier 重放同一 code。同时满足以下条件才放行
          // （返回与原换取一致的 invalid_grant 错误，但不吊销 session / refresh token）：
          //   ① 本次请求 client 与首次消费的 client 一致（防攻击者抢跑换取后，
          //      合法 client 的重试落入良性分支而不触发吊销）；
          //   ② 首次换取未成功签发 token（无关联 OAuthSession）——已有 session
          //      说明 token 已签发，重放一律吊销（RFC 9700 §4.5）；
          //   ③ 距首次消费 ≤ 10 秒（优先取本实例消费记录；跨实例以首次换取创建的
          //      OAuthSession.createdAt 兜底——session 在换取流程中紧随消费创建）；
          //   ④ 本次请求 client 认证已通过（路由入口处完成）且 PKCE verifier
          //      与原 code_challenge 匹配。
          // 任一不满足（client 不符、已有 session、间隔超窗、verifier 不符、
          // 无消费时间依据）即维持吊销。
          // 注：OAuthAuthorizationCode 无 usedAt 字段，消费时间按上述方式近似。
          const consumedAtMem = recentCodeConsumptions.get(hashCode(code));
          const [codeRecord, firstSession] = await Promise.all([
            prisma.oAuthAuthorizationCode.findUnique({
              where: { id: usedCode.id },
              select: { codeChallenge: true, codeChallengeMethod: true },
            }),
            prisma.oAuthSession.findFirst({
              where: { authorizationCodeId: usedCode.id },
              select: { createdAt: true },
            }),
          ]);
          const consumedAt = consumedAtMem ?? firstSession?.createdAt?.getTime() ?? null;
          const withinWindow =
            consumedAt !== null && Date.now() - consumedAt <= CODE_BENIGN_RETRY_WINDOW_MS;
          const pkceMatches =
            !!codeRecord?.codeChallenge &&
            !!code_verifier &&
            verifyPKCE(
              code_verifier,
              codeRecord.codeChallenge,
              codeRecord.codeChallengeMethod || "S256"
            );

          if (usedCode.clientId === client_id && !firstSession && withinWindow && pkceMatches) {
            scheduleSsoEvent({
              event: "token",
              userId: usedCode.userId,
              clientId: client_id,
              clientName: client.name,
              ip,
              success: false,
              detail: { grant_type, reason: "code_replay_benign_retry" },
            });
            return resJson(
              { error: "invalid_grant", error_description: "Authorization code 无效或已被使用" },
              400
            );
          }

          // RFC 9700 §4.5：仅撤销该 code 对应的 OAuthSession（授权码通过
          // authorizationCodeId 与会话一一关联）：
          // - access token 携带 sid，会话撤销后 verifyOAuthAccessToken 即时拒绝；
          // - refresh token 刷新时按 sid 做会话 fail-closed 校验，同样立即失效。
          // 不再按 userId+clientId 全量吊销 refresh token：否则任何曾泄露/被记录的
          // 旧 code 可被反复重放，持续踢掉用户在该 client 下的所有会话（持久 DoS，
          // 且波及后续新登录的会话）。
          await prisma.oAuthSession.updateMany({
            where: {
              authorizationCodeId: usedCode.id,
              clientId: client_id,
              revokedAt: null,
            },
            data: { revokedAt: new Date() },
          });
          scheduleSsoEvent({
            event: "token",
            userId: usedCode.userId,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "code_replay_session_revoked" },
          });
        } else {
          scheduleSsoEvent({
            event: "token",
            userId: undefined,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type, reason: "code_used_or_not_found" },
          });
        }
        return resJson(
          { error: "invalid_grant", error_description: "Authorization code 无效或已被使用" },
          400
        );
      }

      // client_id / redirect_uri / PKCE 校验已在消费前完成（见上方"先查后消费"块）

      // 查询用户信息
      const user = await prisma.user.findUnique({
        where: { id: codeData.userId },
        select: {
          id: true,
          phone: true,
          nickname: true,
          avatar: true,
          membershipLevel: true,
          status: true,
          passwordChangedAt: true,
          sessionsInvalidatedAt: true,
        },
      });

      if (!user || user.status !== "ACTIVE") {
        scheduleSsoEvent({
          event: "token",
          userId: codeData.userId,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "user_inactive" },
        });
        return resJson({ error: "invalid_grant", error_description: "用户账户不可用" }, 400);
      }

      // 授权码签发后用户改密/全设备登出：该 code 属于旧凭据，不得再换取 token。
      const legalConsent = await getConsentStatus(user.id);
      if (legalConsent.required) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "legal_consent_required" },
        });
        return resJson(legalConsentErrorPayload(request), 400);
      }

      const credentialCutoffMs = Math.max(
        user.passwordChangedAt?.getTime() ?? 0,
        user.sessionsInvalidatedAt?.getTime() ?? 0
      );
      if (
        pendingCode &&
        credentialCutoffMs > 0 &&
        pendingCode.createdAt.getTime() < credentialCutoffMs
      ) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "credential_changed_after_code" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "凭据已变更，请重新授权" },
          400
        );
      }

      // 消费授权码后重新读取 client：防止校验 client 之后、创建 session 之前
      // 管理员停用/缩权 client 的竞态（停用事务只撤销已存在的 session）。
      const freshClient = await prisma.oAuthClient.findUnique({
        where: { clientId: client_id },
        select: { isActive: true, scopes: true, sessionsInvalidatedAt: true },
      });
      if (!freshClient || !freshClient.isActive) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "client_inactive_after_code_consume" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "应用已被停用，请重新授权" },
          400
        );
      }

      const scopeStr = codeData.scopes.join(" ");
      // 精确 scope 集合：避免 includes("profile") 把 profile:write 误判为 profile
      const scopeSet = new Set(codeData.scopes);

      // 二次校验 scope：用户 consent 未被撤销且仍覆盖所有请求 scope
      // （防止授权码签发后 consent 被撤销，token 仍被签发的窗口）
      const consent = await prisma.userConsent.findUnique({
        where: { userId_clientId: { userId: user.id, clientId: client_id } },
      });
      if (consent && consent.revokedAt) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "consent_revoked" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "用户已撤销对该应用的授权" },
          400
        );
      }
      // client 在授权码签发后缩权/停用：拒绝已缩权的 code，防止 in-flight 授权绕过
      if (
        freshClient.sessionsInvalidatedAt &&
        pendingCode &&
        pendingCode.createdAt <= freshClient.sessionsInvalidatedAt
      ) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "client_scopes_revoked" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "应用授权范围已变更，请重新授权" },
          400
        );
      }

      const grantedScopes = consent && !consent.revokedAt ? consent.scopes : [];
      const allScopesCovered = codeData.scopes.every(
        (s) =>
          OIDC_IMPLICIT_SCOPES.includes(s) ||
          (grantedScopes.includes(s) && freshClient.scopes.includes(s))
      );
      if (!allScopesCovered) {
        scheduleSsoEvent({
          event: "token",
          userId: user.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type, reason: "scope_not_consented" },
        });
        return resJson(
          { error: "invalid_scope", error_description: "用户尚未授权所有请求的 scope" },
          400
        );
      }

      // DPoP 验证：客户端可选的令牌绑定证明
      let dpopJkt: string | undefined;
      const dpopProof = request.headers.get("DPoP");
      if (dpopProof) {
        // htu 基于公网 origin（反向代理后 request.url 可能是内网地址），path 区分大小写
        const htu = getDPoPHtu(request);
        const dpopResult = await validateDPoPProof(
          dpopProof,
          "POST",
          htu,
          undefined,
          undefined,
          `${client_id}:${user.id}`
        );
        if (!dpopResult.valid) {
          const errorHeaders: Record<string, string> = {};
          if (dpopResult.newNonce) {
            Object.assign(errorHeaders, dpopNonceHeader(dpopResult.newNonce));
          }
          return NextResponse.json(
            { error: dpopResult.error, error_description: dpopResult.errorDescription },
            {
              status: 400,
              headers: { "Cache-Control": "no-store", ...corsHeaders, ...errorHeaders },
            }
          );
        }
        dpopJkt = dpopResult.jkt;
      }

      const refreshExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      // 记录 OAuth Session（关联授权码用于追溯），提前到签发 Access Token 之前：
      // access token 需要携带 sid claim（= sessionId），撤销 session 后
      // verifyOAuthAccessToken 按 sid 查库即时失效。
      // 确保同一 authorizationCode 不会创建重复 session（重试时复用已有 sessionId）
      const existingSession = await prisma.oAuthSession.findFirst({
        where: { authorizationCodeId: codeData.id },
      });
      let sessionId: string;
      if (existingSession) {
        sessionId = existingSession.sessionId;
      } else {
        // 限制同一 user+client 的活跃 session 数：达到上限时撤销最旧的会话
        // （参照 RefreshToken 的 MAX_REFRESH_TOKEN_DEVICES 模式），防止无限增长
        const activeSessions = await prisma.oAuthSession.findMany({
          where: { userId: user.id, clientId: client_id, revokedAt: null },
          orderBy: { createdAt: "asc" },
          select: { id: true, sessionId: true },
        });
        if (activeSessions.length >= MAX_OAUTH_SESSIONS_PER_CLIENT) {
          const sessionsToRevoke = activeSessions.slice(
            0,
            activeSessions.length - MAX_OAUTH_SESSIONS_PER_CLIENT + 1
          );
          await prisma.oAuthSession.updateMany({
            where: { id: { in: sessionsToRevoke.map((s) => s.id) } },
            data: { revokedAt: new Date() },
          });

          // 设备数超限淘汰：逐 sid 通知 RP，避免被淘汰设备残留登录态。
          if (client.backchannelLogoutUri) {
            await enqueueBackchannelLogoutNotifications(
              sessionsToRevoke.map((s) => ({
                userId: user.id,
                clientId: client_id,
                sid: s.sessionId,
                logoutUri: client.backchannelLogoutUri,
              })),
              { perSession: true }
            );
            scheduleBackchannelRedelivery();
          }
        }
        sessionId = crypto.randomUUID();
        await prisma.oAuthSession.create({
          data: {
            userId: user.id,
            clientId: client_id,
            sessionId,
            authorizationCodeId: codeData.id,
            scopes: codeData.scopes,
            expiresAt: refreshExpiresAt,
          },
        });
      }

      // 原始认证时间：ID Token / access token / refresh token 共用，
      // 保证后续 refresh 不会把 auth_time 重置为刷新时间（OIDC max_age 依赖此值）。
      const authTime = codeData.authTime ?? undefined;

      // 签发 Access Token（OAuth 类型），使用 client 自定义 TTL，携带 sid claim
      const accessToken = await signOAuthAccessToken({
        id: user.id,
        phone: user.phone,
        clientId: client_id,
        scope: scopeStr,
        expiresIn: `${client.accessTokenTtlSeconds}s`,
        dpopJkt,
        sid: sessionId,
        authTime,
      });

      // 签发 Refresh Token（携带 client_id / scope / auth_time，用于所有权校验；
      // 同时携带 sid 与 DPoP 绑定 jkt，使刷新/撤销时能定位会话并延续 DPoP 绑定）
      const refreshToken = await signRefreshToken({
        id: user.id,
        clientId: client_id,
        scope: scopeStr,
        sid: sessionId,
        dpopJkt,
        authTime,
      });

      // 保存 Refresh Token（复用现有设备管理）
      const deviceInfo = extractDeviceInfo(request);
      await saveRefreshToken(
        user.id,
        refreshToken,
        refreshExpiresAt,
        deviceInfo,
        client_id,
        sessionId
      );

      // 签发 ID Token（含 at_hash / sid / auth_time）。
      // 仅在 scope 包含 openid 时签名，避免无 OIDC 需求时白付一次签名开销。
      let idToken: string | null = null;
      if (scopeSet.has("openid")) {
        const idTokenClaims: IdTokenClaims = {
          sub: user.id,
          aud: client_id,
          scope: scopeStr,
          at_hash: computeAtHash(accessToken),
          // sid 与 access token 的 sid claim 一致，使 RP 能用 backchannel logout 的 sid 定位会话
          sid: sessionId,
        };
        if (codeData.authTime) idTokenClaims.auth_time = codeData.authTime;
        if (codeData.nonce) idTokenClaims.nonce = codeData.nonce;
        if (scopeSet.has("phone")) idTokenClaims.phone = maskPhone(user.phone);
        if (scopeSet.has("profile")) {
          if (user.nickname) idTokenClaims.nickname = user.nickname;
          // 未自定义头像时回退默认头像的绝对 URL（与 userinfo 口径一致）
          idTokenClaims.avatar = resolveSsoAvatar(user.avatar);
        }
        if (scopeSet.has("membership") && user) {
          const normalizedLevel = normalizeMembershipLevel(user.membershipLevel);
          if (normalizedLevel) idTokenClaims.membership_level = normalizedLevel;
        }
        idToken = await signIdToken(idTokenClaims);
      }

      // 审计日志
      scheduleSsoEvent({
        event: "token",
        userId: user.id,
        clientId: client_id,
        clientName: client.name,
        ip,
        success: true,
        detail: { grant_type: "authorization_code", scope: scopeStr },
      });

      // 记录登录尝试（OAuth 授权码登录）
      await recordLoginAttempt(user.phone, true, request, undefined, "oauth", user.id, client_id);

      const expiresIn =
        getExpiresInFromToken(accessToken) ??
        (client.accessTokenTtlSeconds || DEFAULT_ACCESS_TOKEN_EXPIRES_IN);

      const tokenResponse: Record<string, unknown> = {
        access_token: accessToken,
        // RFC 9449：DPoP 绑定的 token 必须声明 token_type=DPoP，资源服务器据此强制 proof
        token_type: dpopJkt ? "DPoP" : "Bearer",
        expires_in: expiresIn,
        refresh_token: refreshToken,
        refresh_expires_in: 30 * 24 * 60 * 60,
        scope: scopeStr,
      };
      // OIDC：仅当授权 scope 包含 openid 时才返回 id_token
      if (idToken) {
        tokenResponse.id_token = idToken;
      }

      const extraHeaders: Record<string, string> = {};
      if (dpopJkt) {
        // 服务端签发的可验证 nonce（HMAC 签名，后续 validateDPoPProof 会校验）
        Object.assign(extraHeaders, dpopNonceHeader(getDpopNonce(`${client_id}:${user.id}`)));
      }

      return resJson(tokenResponse, 200, extraHeaders);
    }

    // === grant_type: refresh_token ===
    if (grant_type === "refresh_token") {
      const refresh_token = body.refresh_token;
      if (!refresh_token) {
        return resJson({ error: "invalid_grant", error_description: "缺少 refresh_token" }, 400);
      }

      // 先验证 JWT 签名
      const refreshPayload = await verifyRefreshToken(refresh_token);
      if (!refreshPayload) {
        return resJson({ error: "invalid_grant", error_description: "Refresh token 无效" }, 400);
      }

      // Refresh Token 所有权校验：OAuth 流程签发的 token 必须携带 client_id，
      // 且与请求方一致。无 client_id 的旧版内部 token 不允许在 OAuth 端点刷新。
      if (!refreshPayload.client_id) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "missing_client_id" },
        });
        return resJson({ error: "invalid_grant", error_description: "Refresh token 无效" }, 400);
      }
      if (refreshPayload.client_id !== client_id) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: {
            grant_type: "refresh_token",
            reason: "client_id_mismatch",
            expected: refreshPayload.client_id,
          },
        });
        return resJson(
          { error: "invalid_grant", error_description: "Refresh token 与当前 client 不匹配" },
          400
        );
      }

      // 查找当前活跃 OAuthSession：既用于 scope 回退，也用于签发 sid claim。
      // fail-closed：所有撤销路径都会同时撤销 OAuthSession 与 RefreshToken，
      // 若此处找不到活跃 session（已撤销/已过期），说明授权状态已不一致，
      // 直接拒绝刷新，而不是放行无 sid 的 token（无 sid token 不参与会话级即时失效）。
      // sid 定位：refresh token 携带 sid 时按 sessionId 精确查找，防止 sid 漂移
      // （按 user+client 取最新 session 会把 token 绑到无关的新会话上）；
      // 仅无 sid 的旧版 token 保留 user+client 最新活跃会话的回退。
      const now = new Date();
      const session = refreshPayload.sid
        ? await prisma.oAuthSession.findFirst({
            where: {
              sessionId: refreshPayload.sid,
              userId: refreshPayload.id,
              clientId: client_id,
              revokedAt: null,
              expiresAt: { gt: now },
            },
          })
        : await prisma.oAuthSession.findFirst({
            where: {
              userId: refreshPayload.id,
              clientId: client_id,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            orderBy: { createdAt: "desc" },
          });
      if (!session) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "session_not_found" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "会话已失效，请重新授权" },
          400
        );
      }
      // 优先使用原 Refresh Token payload 中的 scope，保证刷新不会扩大权限；
      // 仅当旧 token 未携带 scope 时才从 OAuthSession 回退获取。
      // refresh 的 scope 必须是「旧 token scope ∩ 当前 consent scope ∩ 当前 client.scopes」
      // 的交集，避免 client 缩权/consent 缩权后继续换发已移除的权限。
      const legalConsent = await getConsentStatus(refreshPayload.id);
      if (legalConsent.required) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "legal_consent_required" },
        });
        return resJson(legalConsentErrorPayload(request), 400);
      }

      const consent = await prisma.userConsent.findUnique({
        where: { userId_clientId: { userId: refreshPayload.id, clientId: client_id } },
      });
      if (consent?.revokedAt) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "consent_revoked" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "用户已撤销对该应用的授权" },
          400
        );
      }

      const clientScopes = new Set(client.scopes);
      // 兼容历史 token：无 consent 行时以 client.scopes 为上限；有 consent 时严格取交集。
      const consentScopes = new Set(consent?.scopes ?? client.scopes);
      const effectiveGrantedScopes = (refreshPayload.scope || session.scopes?.join(" ") || "openid")
        .split(" ")
        .filter(Boolean)
        .filter(
          (scope) =>
            OIDC_IMPLICIT_SCOPES.includes(scope) ||
            (clientScopes.has(scope) && consentScopes.has(scope))
        );

      if (effectiveGrantedScopes.length === 0) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "scope_revoked" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "授权范围已失效，请重新授权" },
          400
        );
      }

      // RFC 6749 §6：refresh 请求可携带 scope 参数收窄授权范围。
      // 传入的 scope 必须是当前有效 scope 的子集，否则 invalid_scope。
      let scopeStr = effectiveGrantedScopes.join(" ");
      if (body.scope) {
        const requestedScopes = body.scope.split(" ").filter(Boolean);
        const isSubset =
          requestedScopes.length > 0 &&
          requestedScopes.every((scope) => effectiveGrantedScopes.includes(scope));
        if (!isSubset) {
          scheduleSsoEvent({
            event: "token",
            userId: refreshPayload.id,
            clientId: client_id,
            clientName: client.name,
            ip,
            success: false,
            detail: { grant_type: "refresh_token", reason: "scope_exceeds_grant" },
          });
          return resJson(
            {
              error: "invalid_scope",
              error_description: "请求的 scope 超出原授权范围",
            },
            400
          );
        }
        scopeStr = requestedScopes.join(" ");
      }

      const scopeSet = new Set(scopeStr.split(" ").filter(Boolean));

      // DPoP 绑定延续：原 token 已绑定 DPoP（dpop_jkt）时，刷新必须携带同一密钥的
      // DPoP proof，并把 cnf.jkt 延续到新 access token；否则绑定会在首次刷新后丢失
      const boundJkt = refreshPayload.dpop_jkt;
      let dpopJkt: string | undefined;
      const dpopExtraHeaders: Record<string, string> = {};
      if (boundJkt) {
        const dpopProof = request.headers.get("DPoP");
        if (!dpopProof) {
          return resJson(
            {
              error: "invalid_dpop_proof",
              error_description: "此会话已绑定 DPoP，刷新必须携带 DPoP proof",
            },
            400
          );
        }
        // htu 基于公网 origin（反向代理后 request.url 可能是内网地址），path 区分大小写
        const htu = getDPoPHtu(request);
        const dpopResult = await validateDPoPProof(
          dpopProof,
          "POST",
          htu,
          undefined,
          undefined,
          `${client_id}:${refreshPayload.id}`
        );
        if (!dpopResult.valid) {
          const errorHeaders: Record<string, string> = {};
          if (dpopResult.newNonce) {
            Object.assign(errorHeaders, dpopNonceHeader(dpopResult.newNonce));
          }
          return NextResponse.json(
            { error: dpopResult.error, error_description: dpopResult.errorDescription },
            {
              status: 400,
              headers: { "Cache-Control": "no-store", ...corsHeaders, ...errorHeaders },
            }
          );
        }
        if (dpopResult.jkt !== boundJkt) {
          return resJson(
            {
              error: "invalid_dpop_proof",
              error_description: "DPoP 密钥与绑定的密钥不匹配",
            },
            400
          );
        }
        dpopJkt = boundJkt;
        // 服务端签发的可验证 nonce（HMAC 签名，后续 validateDPoPProof 会校验）
        Object.assign(
          dpopExtraHeaders,
          dpopNonceHeader(getDpopNonce(`${client_id}:${refreshPayload.id}`))
        );
      }

      // 查询用户信息：refresh token 已不再携带明文手机号 claim，
      // 签发 OAuth access token（脱敏 phone claim）与 ID Token 均按 id 查库取数
      const user = await prisma.user.findUnique({
        where: { id: refreshPayload.id },
        select: {
          id: true,
          phone: true,
          nickname: true,
          avatar: true,
          membershipLevel: true,
          status: true,
          // 改密/全设备登出即时失效：签发时间早于失效时间点的 refresh token 一律拒绝
          passwordChangedAt: true,
          sessionsInvalidatedAt: true,
        },
      });

      if (!user || user.status !== "ACTIVE") {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "user_inactive" },
        });
        return resJson({ error: "invalid_grant", error_description: "用户账户不可用" }, 400);
      }

      // 黑名单兜底（纵深防御）：覆盖封禁级联部分失败/时序窗口，
      // 与 access token 侧 verifyOAuthAccessToken 的黑名单检查口径一致
      if (await isTokenBlacklisted(refreshPayload.id)) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "blacklisted" },
        });
        return resJson({ error: "invalid_grant", error_description: "账户已被限制" }, 400);
      }

      // 3.1 改密即时失效（纵深防御，与主站内部刷新口径一致）：
      // 授权码/刷新流程撤销会话后仍可能残留（如撤销失败），此处按签发时间兜底拒绝
      const refreshCutoffMs = Math.max(
        user.passwordChangedAt?.getTime() ?? 0,
        user.sessionsInvalidatedAt?.getTime() ?? 0
      );
      if (
        refreshCutoffMs > 0 &&
        typeof refreshPayload.iat === "number" &&
        refreshPayload.iat < Math.floor(refreshCutoffMs / 1000)
      ) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: "password_changed" },
        });
        return resJson(
          { error: "invalid_grant", error_description: "密码已变更，请重新授权" },
          400
        );
      }

      // OIDC auth_time 必须跨刷新保持不变：优先继承 refresh token 上的原始认证时间，
      // 旧 token 未携带时回退其 iat（首次换发时刻）。该值同时写入新 access/refresh token。
      const authTime = refreshPayload.auth_time ?? refreshPayload.iat;

      // 硬顶：OAuthSession 是固定过期的授权会话，refresh token 滚动续期不得越过
      // session.expiresAt；access token 同样不得超过剩余会话寿命，避免本地 JWKS
      // 验签的 RP 在会话过期后仍接受 access token。
      const sessionTtlSeconds = Math.max(
        1,
        Math.floor((session.expiresAt.getTime() - Date.now()) / 1000)
      );
      const accessTtlSeconds = Math.max(
        1,
        Math.min(client.accessTokenTtlSeconds || DEFAULT_ACCESS_TOKEN_EXPIRES_IN, sessionTtlSeconds)
      );
      const newAccessToken = await signOAuthAccessToken({
        id: refreshPayload.id,
        phone: user.phone,
        clientId: client_id,
        scope: scopeStr,
        expiresIn: `${accessTtlSeconds}s`,
        dpopJkt,
        sid: session.sessionId,
        authTime,
      });

      // 签发新的 Refresh Token 并原子化轮换（继承所有权、scope、sid、auth_time 和 DPoP 绑定）。
      const newRefreshToken = await signRefreshToken(
        {
          id: refreshPayload.id,
          clientId: client_id,
          scope: scopeStr,
          sid: session.sessionId,
          dpopJkt,
          authTime,
        },
        { expiresInSeconds: sessionTtlSeconds }
      );
      const newRefreshExpiresAt = session.expiresAt;

      const deviceInfo = extractDeviceInfo(request);
      const rotationResult = await atomicallyRotateRefreshToken(
        refreshPayload.id,
        refresh_token,
        newRefreshToken,
        newRefreshExpiresAt,
        deviceInfo,
        client_id,
        session.sessionId
      );

      if (!rotationResult.valid) {
        scheduleSsoEvent({
          event: "token",
          userId: refreshPayload.id,
          clientId: client_id,
          clientName: client.name,
          ip,
          success: false,
          detail: { grant_type: "refresh_token", reason: rotationResult },
        });
        return resJson(
          { error: "invalid_grant", error_description: "Refresh token 轮换失败" },
          400
        );
      }

      // 用户信息已在上方查询并校验状态（签发 access/refresh token 前置），此处直接复用

      // 签发新的 ID Token（含 at_hash / sid / auth_time）。
      // 仅在 scope 包含 openid 时签名，避免无 OIDC 需求时白付一次签名开销。
      let idToken: string | null = null;
      if (scopeSet.has("openid")) {
        const idTokenClaims: IdTokenClaims = {
          sub: refreshPayload.id,
          aud: client_id,
          scope: scopeStr,
          at_hash: computeAtHash(newAccessToken),
          // 刷新场景会话不变：sid 沿用原会话，auth_time 沿用原始认证时间
          sid: refreshPayload.sid ?? session.sessionId,
        };
        if (authTime) idTokenClaims.auth_time = authTime;
        if (scopeSet.has("phone") && user) {
          idTokenClaims.phone = maskPhone(user.phone);
        }
        if (scopeSet.has("profile") && user) {
          if (user.nickname) idTokenClaims.nickname = user.nickname;
          // 未自定义头像时回退默认头像的绝对 URL（与 userinfo 口径一致）
          idTokenClaims.avatar = resolveSsoAvatar(user.avatar);
        }
        if (scopeSet.has("membership") && user) {
          const normalizedLevel = normalizeMembershipLevel(user.membershipLevel);
          if (normalizedLevel) idTokenClaims.membership_level = normalizedLevel;
        }
        idToken = await signIdToken(idTokenClaims);
      }

      scheduleSsoEvent({
        event: "token",
        userId: refreshPayload.id,
        clientId: client_id,
        clientName: client.name,
        ip,
        success: true,
        detail: { grant_type: "refresh_token" },
      });

      const refreshExpiresIn = sessionTtlSeconds;
      const newExpiresIn =
        getExpiresInFromToken(newAccessToken) ??
        (client.accessTokenTtlSeconds || DEFAULT_ACCESS_TOKEN_EXPIRES_IN);

      const refreshResponse: Record<string, unknown> = {
        access_token: newAccessToken,
        // RFC 9449：DPoP 绑定的 token 必须声明 token_type=DPoP
        token_type: dpopJkt ? "DPoP" : "Bearer",
        expires_in: newExpiresIn,
        refresh_token: newRefreshToken,
        refresh_expires_in: refreshExpiresIn,
        scope: scopeStr,
      };
      // OIDC：仅当原授权 scope 包含 openid 时才返回 id_token
      if (idToken) {
        refreshResponse.id_token = idToken;
      }

      return resJson(refreshResponse, 200, dpopExtraHeaders);
    }

    // === grant_type: client_credentials ===
    if (grant_type === "client_credentials") {
      // Public Client 不能使用 client_credentials（M2M 场景需要信任客户端）
      if (client.isPublic) {
        return resJson(
          {
            error: "unauthorized_client",
            error_description: "Public Client 不能使用 client_credentials 模式",
          },
          401
        );
      }

      // M2M 场景：Confidential Client 必须提供 client_secret
      if (!client_secret) {
        return resJson(
          { error: "invalid_client", error_description: "client_credentials 需要 client_secret" },
          401
        );
      }

      const scopeRaw = body.scope || "";
      const requestedScopes = scopeRaw.split(" ").filter(Boolean);
      // 校验 scope
      for (const s of requestedScopes) {
        if (!client.scopes.includes(s)) {
          return resJson(
            { error: "invalid_scope", error_description: `Scope '${s}' not allowed` },
            400
          );
        }
      }

      // 签发 Access Token（M2M 场景，sub = client:xxx，无用户身份）
      // userinfo/introspect 通过显式 client_type="m2m" claim 识别此类型（兼容旧的 client: 前缀判断）
      const effectiveScope = scopeRaw || "";
      const accessToken = await signOAuthAccessToken({
        id: `client:${client_id}`,
        phone: "",
        clientId: client_id,
        scope: effectiveScope,
        expiresIn: `${client.accessTokenTtlSeconds}s`,
        scopeVersion: client.scopeVersion,
      });

      const expiresIn =
        getExpiresInFromToken(accessToken) ??
        (client.accessTokenTtlSeconds || DEFAULT_ACCESS_TOKEN_EXPIRES_IN);

      scheduleSsoEvent({
        event: "token",
        clientId: client_id,
        clientName: client.name,
        ip,
        success: true,
        detail: { grant_type: "client_credentials", scope: scopeRaw },
      });

      return resJson({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: expiresIn,
        scope: effectiveScope,
      });
    }

    // 不支持的 grant_type
    return resJson(
      { error: "unsupported_grant_type", error_description: "不支持的 grant_type" },
      400
    );
  } catch (error) {
    apiConsole.error("[OAuth Token] 异常:", error);
    return resJson({ error: "server_error", error_description: "服务器内部错误" }, 500);
  }
}

export async function OPTIONS(request: NextRequest) {
  const corsHeaders = await getOAuthCorsHeaders(request);
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
