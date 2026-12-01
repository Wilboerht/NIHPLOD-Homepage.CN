/**
 * OAuth Token 端点单元测试
 * POST /api/oauth/token
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { decodeJwt } from "jose";

vi.mock("@/lib/privacy-consent", () => ({
  getConsentStatus: vi.fn().mockResolvedValue({
    required: false,
    missing: [],
    versions: { privacy: "2026-11-19", terms: "2026-11-19" },
  }),
}));

// === Mock Prisma（factory 内联，避免 hoisting 引用问题）===
vi.mock("@/lib/prisma", () => {
  const mockPrismaClient = {
    oAuthAuthorizationCode: {
      updateMany: vi.fn(),
      findUnique: vi.fn(),
    },
    oAuthClient: {
      findMany: vi.fn().mockResolvedValue([]),
      // 消费 code 后的 client 活性/scope 复核默认返回启用且全量 scope
      findUnique: vi.fn().mockResolvedValue({
        isActive: true,
        sessionsInvalidatedAt: null,
        scopes: [
          "openid",
          "profile",
          "phone",
          "membership",
          "birthday",
          "profile:write",
          "security:manage",
          "phone:write",
          "account:delete",
          "password:write",
        ],
      }),
    },
    user: {
      findUnique: vi.fn(),
    },
    oAuthSession: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    userConsent: {
      findUnique: vi.fn(),
    },
    refreshToken: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  return {
    prisma: {
      ...mockPrismaClient,
      $transaction: vi.fn((cb: (tx: typeof mockPrismaClient) => unknown) => cb(mockPrismaClient)),
    },
  };
});

// === Mock oauth-client ===
vi.mock("@/lib/oauth-client", () => ({
  verifyOAuthClientSecret: vi.fn(),
}));

// === Mock ratelimit ===
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

// === Mock sso-audit ===
vi.mock("@/lib/sso-audit", () => ({
  recordSsoEvent: vi.fn(),
  scheduleSsoEvent: vi.fn(),
}));

// === Mock auth-security (refresh token rotation, device info) ===
vi.mock("@/lib/auth-security", () => ({
  atomicallyRotateRefreshToken: vi.fn(),
  extractDeviceInfo: vi.fn().mockReturnValue({
    deviceName: "Test",
    ipAddress: "127.0.0.1",
    userAgent: "vitest",
  }),
  saveRefreshToken: vi.fn(),
  recordLoginAttempt: vi.fn(),
  revokeRefreshToken: vi.fn().mockResolvedValue(1),
}));

// === Mock mask-phone ===
vi.mock("@/lib/mask-phone", () => ({
  maskPhone: vi.fn((p: string) => p.slice(0, 3) + "****" + p.slice(-4)),
}));

// === Mock logger ===
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// === Mock oauth-code PKCE ===
vi.mock("@/lib/oauth-code", async () => {
  const actual = await vi.importActual<typeof import("@/lib/oauth-code")>("@/lib/oauth-code");
  return {
    ...actual,
    verifyPKCE: vi.fn().mockReturnValue(true),
  };
});

// === Mock token-blacklist（刷新授权的黑名单兜底检查，默认不拉黑）===
vi.mock("@/lib/token-blacklist", () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(null),
}));

// === Mock dpop ===
vi.mock("@/lib/dpop", () => ({
  validateDPoPProof: vi.fn(),
  dpopNonceHeader: vi.fn((nonce: string) => ({ "DPoP-Nonce": nonce })),
  getDPoPHtu: vi.fn().mockReturnValue("http://localhost/api/oauth/token"),
  getDpopNonce: vi.fn().mockReturnValue("test-nonce"),
}));

import { POST } from "../token/route";
import { verifyOAuthClientSecret } from "@/lib/oauth-client";
import { rateLimit } from "@/lib/ratelimit";
import { atomicallyRotateRefreshToken, revokeRefreshToken } from "@/lib/auth-security";
import { scheduleSsoEvent } from "@/lib/sso-audit";
import { validateDPoPProof } from "@/lib/dpop";
import { isTokenBlacklisted } from "@/lib/token-blacklist";
import { prisma } from "@/lib/prisma";
import { signRefreshToken } from "@/lib/jwt";
import { verifyPKCE } from "@/lib/oauth-code";

function createRequest(body: Record<string, string>, contentType = "application/json"): Request {
  return new Request("http://localhost/api/oauth/token", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: JSON.stringify(body),
  });
}

function validClient() {
  return {
    id: "1",
    clientId: "test-client",
    name: "Test",
    redirectUris: ["https://example.com/cb"],
    postLogoutRedirectUris: [],
    scopes: ["openid", "phone"],
    isActive: true,
    isPublic: false,
    backchannelLogoutUri: null,
    webhookUri: null,
    codeTtlSeconds: 300,
    accessTokenTtlSeconds: 900,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe("POST /api/oauth/token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: null, reason: "not_found" });
  });

  describe("client 认证", () => {
    it("缺少 client_id 或 client_secret 应返回 401", async () => {
      const req = createRequest({ grant_type: "authorization_code" });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("invalid_client");
    });

    it("client_secret 不匹配应返回 401", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: null, reason: "not_found" });
      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "bad-client",
        client_secret: "wrong-secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("invalid_client");
    });

    it("同时使用 Basic 与 body client_secret 两种认证方式应返回 400", async () => {
      const basic = Buffer.from("test-client:secret").toString("base64");
      const req = new Request("http://localhost/api/oauth/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${basic}`,
        },
        body: JSON.stringify({
          grant_type: "authorization_code",
          client_secret: "secret", // body 另带 secret → 双重认证
        }),
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_client");
      expect(body.error_description).toContain("多种客户端认证方式");
      // 冲突在认证前拦截
      expect(verifyOAuthClientSecret).not.toHaveBeenCalled();
    });
  });

  describe("限流（client_id 定向 DoS 防护）", () => {
    it("未认证请求不消耗 client 级限流桶，仅走 IP 桶", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({
        client: null,
        reason: "invalid_secret",
      });
      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "victim-client",
        client_secret: "wrong-secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(401);
      // 只计入 IP 桶；绝不以 client: 前缀消耗受害 client 的全局配额
      expect(rateLimit).toHaveBeenCalledWith("127.0.0.1", "oauth-token");
      const limitKeys = vi.mocked(rateLimit).mock.calls.map((c) => String(c[0]));
      expect(limitKeys.some((k) => k.startsWith("client:"))).toBe(false);
    });

    it("client 认证成功后才计入 client 级限流桶", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      const req = createRequest({
        grant_type: "password", // 不支持的 grant_type，认证通过后尽早退出
        client_id: "test-client",
        client_secret: "secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      expect(rateLimit).toHaveBeenCalledWith("127.0.0.1", "oauth-token");
      expect(rateLimit).toHaveBeenCalledWith("client:test-client", "oauth-token");
    });

    it("已认证 client 超出 client 级配额应返回 429", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 第一次调用（IP 桶）放行，第二次调用（client 桶）超限
      vi.mocked(rateLimit)
        .mockResolvedValueOnce({ success: true } as Awaited<ReturnType<typeof rateLimit>>)
        .mockResolvedValueOnce({ success: false } as Awaited<ReturnType<typeof rateLimit>>);
      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.error).toBe("rate_limited");
    });

    it("IP 级限流触发时直接 429，不再执行 client 认证", async () => {
      vi.mocked(rateLimit).mockResolvedValueOnce({
        success: false,
      } as Awaited<ReturnType<typeof rateLimit>>);
      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(429);
      const body = await res.json();
      expect(body.error).toBe("rate_limited");
      expect(verifyOAuthClientSecret).not.toHaveBeenCalled();
    });
  });

  describe("grant_type=authorization_code", () => {
    it("缺少 authorization code 应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("授权码已使用或不存在应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检找不到 code（findUnique 默认 undefined），且不会发起消费

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "used-code",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("授权码重放（已使用）仅撤销该 code 关联会话，不全量吊销 refresh token（防持久 DoS）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 消费前预检发现 code 已被使用 → 不再发起消费，直接走重放检测
      // 消费前预检 + findUsedAuthorizationCode 均发现 code 存在且已使用 → 判定为重放
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "replayed-code",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      // 仅撤销关联的 OAuthSession（通过 authorizationCodeId）
      expect(prisma.oAuthSession.updateMany).toHaveBeenCalledWith({
        where: { authorizationCodeId: "code-1", clientId: "test-client", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      // 关键回归：不再全量吊销 user+client 的 refresh token（access/refresh 均由
      // 会话 fail-closed 校验兜底，避免旧 code 反复重放踢掉用户所有会话）
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("良性重试（同 client、首次换取未签发 token、10s 内且 PKCE 匹配）返回 invalid_grant 但不吊销会话族", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      const codeRecord = {
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: "some-challenge",
        codeChallengeMethod: "S256",
        expiresAt: new Date(Date.now() + 60000),
        nonce: null,
      };

      // —— 第一次请求：消费成功，但用户不可用导致换取失败（未创建 OAuthSession）——
      (prisma.oAuthAuthorizationCode.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        count: 1,
      });
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ ...codeRecord, used: false }) // 消费前预检
        .mockResolvedValueOnce(codeRecord); // consumeAuthorizationCode 事务内
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const firstReq = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "benign-retry-code",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const firstRes = await POST(firstReq as unknown as NextRequest);
      expect(firstRes.status).toBe(400);

      // —— 第二次请求：同一 client 携带同一 verifier 重放同一 code ——
      // 消费前预检发现 code 已被使用
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        // findUsedAuthorizationCode 发现 code 已被使用
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        // 良性判定查询：code 携带 PKCE challenge
        .mockResolvedValueOnce({ codeChallenge: "some-challenge", codeChallengeMethod: "S256" });
      // 预检发现 code 已被使用 → 不再发起消费（无 updateMany）
      // 首次换取未创建 session（未签发 token）→ 满足良性重试的"无关联 OAuthSession"条件
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "benign-retry-code",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      // 良性重试：不吊销 session 与 refresh token 会话族
      expect(prisma.oAuthSession.updateMany).not.toHaveBeenCalled();
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("首次换取已签发 token（存在关联 OAuthSession）的重放：仅撤销会话，不全量吊销 token", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 消费前预检 + findUsedAuthorizationCode 均发现 code 已被使用
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        // 良性判定查询：code 携带 PKCE challenge
        .mockResolvedValueOnce({ codeChallenge: "some-challenge", codeChallengeMethod: "S256" });
      // 预检发现 code 已被使用 → 不再发起消费（无 updateMany）
      // 首次换取已成功创建 session（token 已签发）→ 即使间隔 ≤10s 且 PKCE 匹配也一律吊销
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        createdAt: new Date(),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "issued-then-replayed-code",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      expect(prisma.oAuthSession.updateMany).toHaveBeenCalledWith({
        where: { authorizationCodeId: "code-1", clientId: "test-client", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      // 不再按 userId+clientId 全量吊销 refresh token
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("重放间隔超过 10 秒（session 创建于 60s 前）仍仅撤销会话", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检发现 code 已被使用 → 不再发起消费（无 updateMany）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        // 消费前预检：code 已被使用
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        // findUsedAuthorizationCode：code 已被使用
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        .mockResolvedValueOnce({
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
        });
      // 首次换取发生在 60 秒前，超出良性重试窗口
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        createdAt: new Date(Date.now() - 60 * 1000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "slow-replay-code",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      expect(prisma.oAuthSession.updateMany).toHaveBeenCalledWith({
        where: { authorizationCodeId: "code-1", clientId: "test-client", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      // 仅撤销会话；不再全量吊销 refresh token
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("重放请求 PKCE verifier 不符仍撤销会话（真实重放防护不削弱）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检发现 code 已被使用 → 不再发起消费（无 updateMany）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        // 消费前预检：code 已被使用
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        // findUsedAuthorizationCode：code 已被使用
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          used: true,
        })
        .mockResolvedValueOnce({
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
        });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        createdAt: new Date(),
      });
      // verifier 与 code_challenge 不匹配
      vi.mocked(verifyPKCE).mockReturnValueOnce(false);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "evil-replay-code",
        code_verifier: "wrong-verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      expect(prisma.oAuthSession.updateMany).toHaveBeenCalledWith({
        where: { authorizationCodeId: "code-1", clientId: "test-client", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(revokeRefreshToken).not.toHaveBeenCalled();
    });

    it("请求体非法 JSON 应返回 400 invalid_request 且响应不可缓存", async () => {
      const req = new Request("http://localhost/api/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_request");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("pragma")).toBe("no-cache");
    });

    it("授权码过期应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检命中已过期 code → 不发起消费，走"无效或已使用"错误路径
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: null,
        codeChallengeMethod: null,
        expiresAt: new Date(Date.now() - 10000), // 已过期
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "expired-code",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("client_id 与授权码不匹配应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({
        client: {
          ...validClient(),
          clientId: "other-client",
        },
        reason: "ok",
      });
      // 预检命中未消费 code 但 client_id 不匹配 → 不发起消费（updateMany 不应被调用）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client", // 与请求的 other-client 不匹配
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: null,
        codeChallengeMethod: null,
        expiresAt: new Date(Date.now() + 60000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "other-client",
        client_secret: "secret",
        code: "code",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      // client_id 不匹配时不消费授权码（防燃烧）
      expect(prisma.oAuthAuthorizationCode.updateMany).not.toHaveBeenCalled();
    });

    it("缺少 redirect_uri 应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检命中未消费 code 但凭证校验失败 → 不发起消费（updateMany 不应被调用）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: "some-challenge",
        codeChallengeMethod: "S256",
        expiresAt: new Date(Date.now() + 60000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("redirect_uri 与授权请求不一致应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检命中未消费 code 但凭证校验失败 → 不发起消费（updateMany 不应被调用）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: "some-challenge",
        codeChallengeMethod: "S256",
        expiresAt: new Date(Date.now() + 60000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        redirect_uri: "https://evil.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("PKCE code_verifier 缺失应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检命中未消费 code 但凭证校验失败 → 不发起消费（updateMany 不应被调用）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: "some-challenge",
        codeChallengeMethod: "S256",
        expiresAt: new Date(Date.now() + 60000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        redirect_uri: "https://example.com/cb",
        // 缺少 code_verifier
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("燃烧 DoS 防护：持有 code 但无/错凭证的请求不消费授权码（先查后消费）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: "some-challenge",
        codeChallengeMethod: "S256",
        expiresAt: new Date(Date.now() + 60000),
        nonce: null,
        used: false,
      });
      // verifier 与 code_challenge 不匹配
      vi.mocked(verifyPKCE).mockReturnValueOnce(false);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "burn-attempt-code",
        redirect_uri: "https://example.com/cb",
        code_verifier: "wrong-verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      // 关键断言：授权码未被消费（合法用户后续仍可用正确 verifier 完成换取）
      expect(prisma.oAuthAuthorizationCode.updateMany).not.toHaveBeenCalled();
      // 燃烧行为记入审计日志
      expect(scheduleSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          detail: expect.objectContaining({ reason: "pkce_failed" }),
        })
      );
    });

    it("授权码未携带 PKCE 应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 预检命中未消费 code 但无 PKCE challenge → 不发起消费（updateMany 不应被调用）
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "code-1",
        clientId: "test-client",
        userId: "user-1",
        redirectUri: "https://example.com/cb",
        scopes: ["openid"],
        code: "hashed-code",
        codeChallenge: null,
        codeChallengeMethod: null,
        expiresAt: new Date(Date.now() + 60000),
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(body.error_description).toContain("PKCE");
    });

    it("签发成功：先创建 OAuthSession，access token 携带其 sessionId 作为 sid claim", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthAuthorizationCode.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        count: 1,
      });
      // 先查后消费：消费前预检与 consumeAuthorizationCode 事务内各查一次
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
          authTime: 1700000000,
        });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      // 无已有 session → 新建
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();

      // session 在签发 access token 前创建，sid 与 sessionId 一致
      expect(prisma.oAuthSession.create).toHaveBeenCalled();
      const createArg = (prisma.oAuthSession.create as ReturnType<typeof vi.fn>).mock
        .calls[0][0] as { data: { sessionId: string } };
      expect(createArg.data.sessionId).toBeTruthy();
      expect(decodeJwt(body.access_token).sid).toBe(createArg.data.sessionId);
      // ID Token 同步携带 sid（backchannel logout 可按会话定位）与 auth_time（max_age 校验）
      const idTokenPayload = decodeJwt(body.id_token);
      expect(idTokenPayload.sid).toBe(createArg.data.sessionId);
      expect(idTokenPayload.auth_time).toBe(1700000000);
    });

    it("授权码已有 session（重试）时复用其 sessionId 作为 sid，不重复创建", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthAuthorizationCode.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        count: 1,
      });
      // 先查后消费：消费前预检与 consumeAuthorizationCode 事务内各查一次
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "session-row-1",
        sessionId: "sess-existing",
      });

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(prisma.oAuthSession.create).not.toHaveBeenCalled();
      expect(decodeJwt(body.access_token).sid).toBe("sess-existing");
    });

    it("同一 user+client 活跃 session 达到上限（10）时撤销最旧会话后再新建", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthAuthorizationCode.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        count: 1,
      });
      // 先查后消费：消费前预检与 consumeAuthorizationCode 事务内各查一次
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      // 无同 code 的已有 session → 走新建分支
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      // 已有 10 个活跃 session（最旧为 s-oldest）
      (prisma.oAuthSession.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { id: "s-oldest" },
        ...Array.from({ length: 9 }, (_, i) => ({ id: `s-${i + 2}` })),
      ]);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code-session-cap",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      // 撤销最旧的 1 个会话（revokedAt 标记，不删除记录）
      expect(prisma.oAuthSession.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["s-oldest"] } },
        data: { revokedAt: expect.any(Date) },
      });
      expect(prisma.oAuthSession.create).toHaveBeenCalled();
    });

    it("活跃 session 未达上限时不撤销任何会话", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthAuthorizationCode.updateMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        count: 1,
      });
      // 先查后消费：消费前预检与 consumeAuthorizationCode 事务内各查一次
      (prisma.oAuthAuthorizationCode.findUnique as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        })
        .mockResolvedValueOnce({
          id: "code-1",
          clientId: "test-client",
          userId: "user-1",
          redirectUri: "https://example.com/cb",
          scopes: ["openid"],
          code: "hashed-code",
          codeChallenge: "some-challenge",
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + 60000),
          nonce: null,
        });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.oAuthSession.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { id: "s-1" },
        { id: "s-2" },
      ]);

      const req = createRequest({
        grant_type: "authorization_code",
        client_id: "test-client",
        client_secret: "secret",
        code: "code-under-cap",
        redirect_uri: "https://example.com/cb",
        code_verifier: "verifier",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      expect(prisma.oAuthSession.updateMany).not.toHaveBeenCalled();
      expect(prisma.oAuthSession.create).toHaveBeenCalled();
    });
  });

  describe("grant_type=refresh_token", () => {
    it("缺少 refresh_token 应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("refresh token 无效应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // verifyRefreshToken 会尝试验证 JWT，mock 返回 null 即无效
      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: "invalid-token",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
    });

    it("refresh token 的 client_id 与请求不一致应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 签发属于 other-client 的 refresh token
      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "other-client",
        scope: "openid",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(body.error_description).toContain("client");
    });

    it("refresh token 携带匹配 client_id 时应进入轮换流程", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // atomicallyRotateRefreshToken 默认返回 undefined，会导致轮换失败；
      // 这里 mock 为成功，验证 client_id 校验通过
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-rotate-1",
        scopes: ["openid", "phone"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid phone",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      // RFC 6749 §5.1：token 响应不得被缓存
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("pragma")).toBe("no-cache");
      const body = await res.json();
      expect(body.access_token).toBeDefined();
      expect(body.refresh_token).toBeDefined();
      expect(body.scope).toBe("openid phone");
    });

    it("client.scopes 未显式包含 openid 时仍保留隐式 openid 并签发 ID Token", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({
        client: { ...validClient(), scopes: ["phone"] },
        reason: "ok",
      });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-implicit-openid",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });
      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
      });

      const res = await POST(
        createRequest({
          grant_type: "refresh_token",
          client_id: "test-client",
          client_secret: "secret",
          refresh_token: refreshToken,
        }) as unknown as NextRequest
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.scope).toBe("openid");
      expect(body.id_token).toBeDefined();
    });

    it("传入原授权 scope 子集时按子集签发新 token（RFC 6749 §6 scope 收窄）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-scope-1",
        scopes: ["openid", "phone"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid phone",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
        scope: "openid", // 收窄：仅请求原授权 scope 的子集
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.scope).toBe("openid");
      expect(decodeJwt(body.access_token).scope).toBe("openid");
      expect(decodeJwt(body.refresh_token).scope).toBe("openid");
    });

    it("请求的 scope 超出原授权范围应返回 invalid_scope，且不执行轮换", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-scope-2",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
        scope: "openid phone", // phone 不在原授权 scope 中
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_scope");
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
    });

    it("refresh 签发的新 access token 携带活跃 session 的 sessionId 作为 sid claim", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-refresh-1",
        scopes: ["openid", "phone"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid phone",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(decodeJwt(body.access_token).sid).toBe("sess-refresh-1");
    });

    it("刷新必须继承原始 auth_time，不得被刷新时间重置", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-auth-time-1",
        scopes: ["openid", "phone"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: "n",
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const originalAuthTime = 1700000000;
      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid phone",
        sid: "sess-auth-time-1",
        authTime: originalAuthTime,
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(decodeJwt(body.access_token).auth_time).toBe(originalAuthTime);
      expect(decodeJwt(body.refresh_token).auth_time).toBe(originalAuthTime);
      expect(decodeJwt(body.id_token).auth_time).toBe(originalAuthTime);
    });

    it("无活跃 OAuthSession 时应拒绝刷新（fail-closed），不执行轮换", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
    });

    it("重用已撤销 RT：轮换返回 revoked 时应拒绝并记录审计（家族吊销由轮换事务内完成）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      // 轮换层检测到顺序重用：事务内已吊销家族 + 撤销 session + recordSsoEvent，
      // 此处验证路由据此拒绝并记录失败事件
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: false,
        reason: "revoked",
        familyRevokedCount: 2,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        sid: "sess-1",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(scheduleSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "token",
          userId: "user-1",
          clientId: "test-client",
          success: false,
        })
      );
    });

    it("RT 携带 sid 时按 sessionId 精确查找会话，新 token 保持原 sid", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-bound-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        sid: "sess-bound-1",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      // 按 sid 精确定位会话，而非 user+client 取最新（防 sid 漂移）
      expect(prisma.oAuthSession.findFirst).toHaveBeenCalledWith({
        where: {
          sessionId: "sess-bound-1",
          userId: "user-1",
          clientId: "test-client",
          revokedAt: null,
          expiresAt: { gt: expect.any(Date) },
        },
      });
      const body = await res.json();
      expect(decodeJwt(body.access_token).sid).toBe("sess-bound-1");
      expect(decodeJwt(body.refresh_token).sid).toBe("sess-bound-1");
    });

    it("RT 携带的 sid 对应会话已撤销/不存在时应拒绝刷新（fail-closed）", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      // 按 sid 精确查找：该会话已撤销 → 查不到活跃 session
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        sid: "sess-revoked-1",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(prisma.oAuthSession.findFirst).toHaveBeenCalledWith({
        where: expect.objectContaining({ sessionId: "sess-revoked-1" }),
      });
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
    });

    it("refresh token 已绑定 DPoP 时，缺少 DPoP proof 应返回 400 且不执行轮换", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-dpop-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        dpopJkt: "jkt-bound",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_dpop_proof");
      expect(validateDPoPProof).not.toHaveBeenCalled();
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
    });

    it("DPoP proof 的 jkt 与绑定不一致应返回 400", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-dpop-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      vi.mocked(validateDPoPProof).mockResolvedValue({ valid: true, jkt: "jkt-other" });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        dpopJkt: "jkt-bound",
      });

      const req = new Request("http://localhost/api/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", DPoP: "proof-jwt" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: "test-client",
          client_secret: "secret",
          refresh_token: refreshToken,
        }),
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_dpop_proof");
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
    });

    it("DPoP proof 验证通过时，新 access token 携带 cnf.jkt 且新 refresh token 延续绑定", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(validateDPoPProof).mockResolvedValue({ valid: true, jkt: "jkt-bound" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-dpop-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
        dpopJkt: "jkt-bound",
      });

      const req = new Request("http://localhost/api/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", DPoP: "proof-jwt" },
        body: JSON.stringify({
          grant_type: "refresh_token",
          client_id: "test-client",
          client_secret: "secret",
          refresh_token: refreshToken,
        }),
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      // 签发新的服务端 nonce，供下一次 proof 使用
      expect(res.headers.get("dpop-nonce")).toBe("test-nonce");
      const body = await res.json();
      // cnf.jkt 延续到新 access token
      expect((decodeJwt(body.access_token).cnf as { jkt?: string }).jkt).toBe("jkt-bound");
      // 绑定延续到新 refresh token（下一次刷新仍要求 DPoP proof）
      expect(decodeJwt(body.refresh_token).dpop_jkt).toBe("jkt-bound");
    });

    it("用户已被拉黑（黑名单兜底）：返回 400 invalid_grant，不执行轮换", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(isTokenBlacklisted).mockResolvedValueOnce({ reason: "banned" });
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-bl-1",
        scopes: ["openid"],
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_grant");
      expect(body.error_description).toContain("账户已被限制");
      expect(isTokenBlacklisted).toHaveBeenCalledWith("user-1");
      expect(atomicallyRotateRefreshToken).not.toHaveBeenCalled();
      expect(scheduleSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "token",
          success: false,
          detail: { grant_type: "refresh_token", reason: "blacklisted" },
        })
      );
    });

    it("refresh 换发的新 refresh token 过期时间按 OAuthSession.expiresAt 封顶", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      vi.mocked(atomicallyRotateRefreshToken).mockResolvedValue({
        valid: true,
      } as unknown as Awaited<ReturnType<typeof atomicallyRotateRefreshToken>>);
      // 会话 1 小时后到期：新 refresh token 的 TTL 必须随之封顶，而非内部默认 30 天
      const sessionExpiresAt = new Date(Date.now() + 3600 * 1000);
      (prisma.oAuthSession.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        sessionId: "sess-cap-1",
        scopes: ["openid"],
        expiresAt: sessionExpiresAt,
      });
      (prisma.userConsent.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        id: "user-1",
        phone: "13800138000",
        nickname: null,
        avatar: null,
        membershipLevel: null,
        status: "ACTIVE",
      });

      const refreshToken = await signRefreshToken({
        id: "user-1",
        clientId: "test-client",
        scope: "openid",
      });

      const req = createRequest({
        grant_type: "refresh_token",
        client_id: "test-client",
        client_secret: "secret",
        refresh_token: refreshToken,
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();
      const newRefreshPayload = decodeJwt(body.refresh_token);
      const ttl = newRefreshPayload.exp! - newRefreshPayload.iat!;
      // ≈ 3600 秒（允许数秒执行偏差），显著小于内部默认 30 天
      expect(ttl).toBeGreaterThan(3500);
      expect(ttl).toBeLessThanOrEqual(3600);
      expect(body.refresh_expires_in).toBe(ttl);
      // DB 侧 refresh token 记录的过期时间与会话一致（硬顶）
      expect(atomicallyRotateRefreshToken).toHaveBeenCalledWith(
        "user-1",
        refreshToken,
        expect.any(String),
        sessionExpiresAt,
        expect.anything(),
        "test-client",
        "sess-cap-1"
      );
    });
  });

  describe("grant_type=client_credentials", () => {
    it("M2M token 无 session，不携带 sid claim", async () => {
      vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
      const req = createRequest({
        grant_type: "client_credentials",
        client_id: "test-client",
        client_secret: "secret",
        scope: "openid",
      });
      const res = await POST(req as unknown as NextRequest);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = decodeJwt(body.access_token);
      expect(payload.client_type).toBe("m2m");
      expect(payload.sid).toBeUndefined();
      expect(prisma.oAuthSession.findFirst).not.toHaveBeenCalled();
    });
  });

  it("不支持的 grant_type 应返回 400", async () => {
    vi.mocked(verifyOAuthClientSecret).mockResolvedValue({ client: validClient(), reason: "ok" });
    const req = createRequest({
      grant_type: "password",
      client_id: "test-client",
      client_secret: "secret",
    });
    const res = await POST(req as unknown as NextRequest);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("unsupported_grant_type");
  });
});
