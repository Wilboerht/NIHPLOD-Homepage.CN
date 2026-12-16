import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { generateKeyPairSync } from "crypto";
import { SignJWT, decodeJwt } from "jose";

// === Mock Prisma（sid 会话校验查 OAuthSession；M2M 校验查 OAuthClient；改密即时失效查 user.passwordChangedAt）===
vi.mock("@/lib/prisma", () => ({
  prisma: {
    oAuthSession: {
      findUnique: vi.fn(),
    },
    oAuthClient: {
      findUnique: vi.fn().mockResolvedValue({ isActive: true, scopeVersion: 0 }),
    },
    user: {
      // 默认未改过密码：不影响既有验证用例
      findUnique: vi.fn().mockResolvedValue({ passwordChangedAt: null }),
    },
  },
}));

import {
  signToken,
  verifyToken,
  signUserToken,
  verifyUserToken,
  signRefreshToken,
  verifyRefreshToken,
  signOAuthAccessToken,
  verifyOAuthAccessToken,
  signLogoutToken,
  verifyLogoutToken,
  signIdToken,
  verifyIdToken,
  invalidateM2mClientCache,
  _clearVerifyCache,
} from "@/lib/jwt";
import { prisma } from "@/lib/prisma";
import { getIssuer } from "@/lib/oauth-constants";
import { revokeAccessToken } from "@/lib/token-blacklist";

describe("JWT 工具", () => {
  describe("管理员 Token", () => {
    it("应能签发并验证管理员 Token", async () => {
      const token = await signToken({
        id: "admin-1",
        email: "admin@example.com",
        name: "Admin",
        role: "owner",
        ver: 0,
      });

      expect(token).toBeTruthy();

      const payload = await verifyToken(token);
      expect(payload).toMatchObject({
        id: "admin-1",
        email: "admin@example.com",
        name: "Admin",
        role: "owner",
        type: "admin",
      });
    });

    it("应拒绝非管理员 Token", async () => {
      const userToken = await signUserToken({ id: "user-1" });
      const result = await verifyToken(userToken);
      expect(result).toBeNull();
    });

    it("应拒绝伪造 Token", async () => {
      const result = await verifyToken("this.is.not_valid");
      expect(result).toBeNull();
    });
  });

  describe("C 端用户 Token", () => {
    it("应能签发并验证用户 Access Token", async () => {
      const token = await signUserToken({ id: "user-1" });
      const payload = await verifyUserToken(token);
      expect(payload).toMatchObject({
        id: "user-1",
        type: "user",
      });
    });

    it("签发的用户 Access Token 不应携带明文手机号", async () => {
      const token = await signUserToken({ id: "user-1" });
      expect(decodeJwt(token).phone).toBeUndefined();
      const payload = await verifyUserToken(token);
      expect(payload?.phone).toBeUndefined();
    });

    it("应拒绝管理员 Token 作为用户 Token", async () => {
      const adminToken = await signToken({
        id: "admin-1",
        email: "admin@example.com",
        name: "Admin",
        role: "owner",
        ver: 0,
      });
      const result = await verifyUserToken(adminToken);
      expect(result).toBeNull();
    });

    it("应拒绝伪造 Token", async () => {
      const result = await verifyUserToken("invalid.token.here");
      expect(result).toBeNull();
    });

    it("传入 authTime 时应写入 auth_time claim 且验证后可读回", async () => {
      const authTime = Math.floor(Date.now() / 1000) - 3600; // 1 小时前认证
      const token = await signUserToken({ id: "user-1", authTime });
      const payload = await verifyUserToken(token);
      expect(payload?.auth_time).toBe(authTime);
    });

    it("未传 authTime 时不携带 auth_time claim（向后兼容）", async () => {
      const token = await signUserToken({ id: "user-1" });
      const payload = await verifyUserToken(token);
      expect(payload?.auth_time).toBeUndefined();
    });

    it("签发时应携带 jti，且 jti 被撤销后验证返回 null", async () => {
      const token = await signUserToken({ id: "user-1" });
      const claims = decodeJwt(token);
      expect(claims.jti).toBeTruthy();

      // 撤销前可验证
      expect(await verifyUserToken(token)).not.toBeNull();

      // 登出语义：撤销 jti 后该 token 立即失效
      await revokeAccessToken(claims.jti as string);
      // 撤销检查有 5s 进程内缓存，测试场景清空缓存以验证撤销后的行为
      _clearVerifyCache();
      expect(await verifyUserToken(token)).toBeNull();
    });

    it("改密后签发的旧 token 应被拒绝，改密前签发的新 token 不受影响", async () => {
      const { prisma } = await import("@/lib/prisma");
      const token = await signUserToken({ id: "user-1" });

      // 密码在 token 签发之后被修改 → 旧 token 立即失效（无需黑名单，无自锁窗口）
      _clearVerifyCache();
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        passwordChangedAt: new Date(Date.now() + 5_000),
      } as never);
      expect(await verifyUserToken(token)).toBeNull();

      // 密码变更早于签发时间 → 正常验证（受害者重新登录后的新 token）
      // passwordChangedAt 有 5s 进程内缓存，清空后第二次验证才会重新查库
      _clearVerifyCache();
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        passwordChangedAt: new Date(Date.now() - 60_000),
      } as never);
      expect(await verifyUserToken(token)).toMatchObject({ id: "user-1" });
      _clearVerifyCache();
    });

    it("全设备登出后签发的旧 token 应被拒绝，登出前签发的新 token 不受影响", async () => {
      const { prisma } = await import("@/lib/prisma");
      const token = await signUserToken({ id: "user-1" });

      // 全设备登出时间晚于 token 签发时间 → 旧 token 立即失效
      _clearVerifyCache();
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        passwordChangedAt: null,
        sessionsInvalidatedAt: new Date(Date.now() + 5_000),
      } as never);
      expect(await verifyUserToken(token)).toBeNull();

      // 全设备登出时间早于签发时间 → 正常验证（重新登录后的新 token）
      _clearVerifyCache();
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        passwordChangedAt: null,
        sessionsInvalidatedAt: new Date(Date.now() - 60_000),
      } as never);
      expect(await verifyUserToken(token)).toMatchObject({ id: "user-1" });
      _clearVerifyCache();
    });

    it("passwordChangedAt 与 sessionsInvalidatedAt 取较晚者作为失效口径", async () => {
      const { prisma } = await import("@/lib/prisma");
      const token = await signUserToken({ id: "user-1" });

      // 改密时间早于签发时间，但全设备登出时间晚于签发时间 → 仍拒绝
      _clearVerifyCache();
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        passwordChangedAt: new Date(Date.now() - 60_000),
        sessionsInvalidatedAt: new Date(Date.now() + 5_000),
      } as never);
      expect(await verifyUserToken(token)).toBeNull();
      _clearVerifyCache();
    });
  });

  describe("Refresh Token", () => {
    it("应能签发并验证 Refresh Token（不再携带明文手机号 claim）", async () => {
      const token = await signRefreshToken({ id: "user-1" });
      const payload = await verifyRefreshToken(token);
      expect(payload).toMatchObject({
        id: "user-1",
        type: "refresh",
      });
      // 安全约定：refresh token 不写入明文手机号（与 access token 移除 phone 同方向）
      expect(payload?.phone).toBeUndefined();
    });

    it("应拒绝 Access Token 作为 Refresh Token", async () => {
      const accessToken = await signUserToken({ id: "user-1" });
      const result = await verifyRefreshToken(accessToken);
      expect(result).toBeNull();
    });

    it("传入 authTime 时应写入 auth_time claim（refresh 换发跨轮穿透传）", async () => {
      const authTime = Math.floor(Date.now() / 1000) - 3600;
      const token = await signRefreshToken({ id: "user-1", authTime });
      const payload = await verifyRefreshToken(token);
      expect(payload?.auth_time).toBe(authTime);
    });

    it("传入 expiresInSeconds 时按指定秒数过期（OAuth 会话封顶场景）", async () => {
      const token = await signRefreshToken({ id: "user-1" }, { expiresInSeconds: 300 });
      const payload = await verifyRefreshToken(token);
      expect(payload).not.toBeNull();
      expect(payload!.exp! - payload!.iat!).toBe(300);
    });

    it("缺省不传 expiresInSeconds 时仍为 30 天（内部行为不变）", async () => {
      const token = await signRefreshToken({ id: "user-1" });
      const payload = await verifyRefreshToken(token);
      expect(payload).not.toBeNull();
      expect(payload!.exp! - payload!.iat!).toBe(30 * 24 * 60 * 60);
    });
  });

  // algorithms 白名单收窄：公钥分支仅 RS256，对称密钥分支仅 HS256
  describe("OAuth Access Token RS256 配置下的算法收窄", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

    beforeAll(() => {
      vi.stubEnv("JWT_ACCESS_PRIVATE_KEY", privatePem);
      vi.stubEnv("JWT_ACCESS_PUBLIC_KEY", publicPem);
    });

    afterAll(() => {
      vi.unstubAllEnvs();
    });

    // 用 HS256 对称密钥伪造的 access_token（payload 完全合法，仅签名算法不同）
    async function signHs256OAuthToken(): Promise<string> {
      return (
        new SignJWT({
          id: "user-1",
          client_id: "client-1",
          scope: "openid",
          type: "access_token",
        })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuedAt()
          // issuer 与签发侧统一（oauth-constants.getIssuer() 的回退链）
          .setIssuer(getIssuer())
          .setAudience("client-1")
          .setExpirationTime("15m")
          .sign(new TextEncoder().encode(process.env.JWT_ACCESS_SECRET!))
      );
    }

    it("RS256 配置下应正常验证 RS256 签名的 token", async () => {
      const token = await signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-1",
        scope: "openid",
      });
      const payload = await verifyOAuthAccessToken(token, "client-1");
      expect(payload).toMatchObject({ id: "user-1", client_id: "client-1" });
    });

    it("RS256 配置且未启用 HS256 回退时，应拒绝 HS256 签名的 token", async () => {
      vi.stubEnv("ALLOW_HS256_FALLBACK", "");
      const hs256Token = await signHs256OAuthToken();
      expect(await verifyOAuthAccessToken(hs256Token, "client-1")).toBeNull();
    });

    it("显式启用 ALLOW_HS256_FALLBACK 时，HS256 旧 token 仍可验证（回退逻辑不破坏）", async () => {
      vi.stubEnv("ALLOW_HS256_FALLBACK", "true");
      const hs256Token = await signHs256OAuthToken();
      const payload = await verifyOAuthAccessToken(hs256Token, "client-1");
      expect(payload).toMatchObject({ id: "user-1" });
    });
  });

  // 管理员重置密码后，旧 OAuth access token 也应通过 passwordChangedAt/会话失效时间即时失效，
  // 且用户重新登录签发的新 token 不应被 user 级黑名单误拦（回归 8h 锁死）。
  describe("OAuth Access Token credential cutoff", () => {
    const userFindUnique = prisma.user.findUnique as ReturnType<typeof vi.fn>;

    it("改密后旧 token 失效、新 token 放行", async () => {
      const oldToken = await signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-1",
        scope: "openid",
      });

      _clearVerifyCache();
      userFindUnique.mockResolvedValueOnce({
        passwordChangedAt: new Date(Date.now() + 60_000),
        sessionsInvalidatedAt: null,
      } as never);
      expect(await verifyOAuthAccessToken(oldToken, "client-1")).toBeNull();

      const newToken = await signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-1",
        scope: "openid",
      });
      _clearVerifyCache();
      userFindUnique.mockResolvedValueOnce({
        passwordChangedAt: new Date(Date.now() - 60_000),
        sessionsInvalidatedAt: null,
      } as never);
      expect(await verifyOAuthAccessToken(newToken, "client-1")).toMatchObject({
        id: "user-1",
      });
    });
  });

  // sid 会话校验：携带 sid 的 access token 按 OAuthSession 状态即时失效
  describe("OAuth Access Token sid 会话校验", () => {
    const mockFindUnique = prisma.oAuthSession.findUnique as ReturnType<typeof vi.fn>;

    function activeSession() {
      return {
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3600_000),
        userId: "user-1",
        clientId: "client-1",
      };
    }

    async function signSidToken(sid = "sess-1") {
      return signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-1",
        scope: "openid",
        sid,
      });
    }

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("传入 sid 时签发的 token 应携带 sid claim", async () => {
      mockFindUnique.mockResolvedValue(activeSession());
      const token = await signSidToken();
      expect(decodeJwt(token).sid).toBe("sess-1");
    });

    it("sid 对应有效 session 时验证通过", async () => {
      mockFindUnique.mockResolvedValue(activeSession());
      const token = await signSidToken();
      const payload = await verifyOAuthAccessToken(token, "client-1");
      expect(payload).toMatchObject({ id: "user-1", sid: "sess-1" });
      expect(mockFindUnique).toHaveBeenCalledWith({
        where: { sessionId: "sess-1" },
        select: { revokedAt: true, expiresAt: true, userId: true, clientId: true },
      });
    });

    it("sid 对应其他用户或 client 的 session 时拒绝", async () => {
      const token = await signSidToken();
      mockFindUnique.mockResolvedValue({ ...activeSession(), userId: "user-2" });
      expect(await verifyOAuthAccessToken(token, "client-1")).toBeNull();
      mockFindUnique.mockResolvedValue({ ...activeSession(), clientId: "client-2" });
      expect(await verifyOAuthAccessToken(token, "client-1")).toBeNull();
    });

    it("session 被撤销（revokedAt 非空）应返回 null", async () => {
      mockFindUnique.mockResolvedValue({
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      });
      const token = await signSidToken();
      expect(await verifyOAuthAccessToken(token, "client-1")).toBeNull();
    });

    it("session 不存在应返回 null（fail-closed）", async () => {
      mockFindUnique.mockResolvedValue(null);
      const token = await signSidToken();
      expect(await verifyOAuthAccessToken(token, "client-1")).toBeNull();
    });

    it("session 已过期应返回 null", async () => {
      mockFindUnique.mockResolvedValue({
        revokedAt: null,
        expiresAt: new Date(Date.now() - 1000),
      });
      const token = await signSidToken();
      expect(await verifyOAuthAccessToken(token, "client-1")).toBeNull();
    });

    it("无 sid 的旧 token 行为不变：仍按原逻辑验证通过且不查库", async () => {
      const token = await signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-1",
        scope: "openid",
      });
      expect(decodeJwt(token).sid).toBeUndefined();
      const payload = await verifyOAuthAccessToken(token, "client-1");
      expect(payload).toMatchObject({ id: "user-1" });
      expect(mockFindUnique).not.toHaveBeenCalled();
    });

    it("M2M client_credentials token 无 sid 不受影响（不查 session）", async () => {
      (prisma.oAuthClient.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
        isActive: true,
      });
      invalidateM2mClientCache("client-1");
      const token = await signOAuthAccessToken({
        id: "client:client-1",
        phone: "",
        clientId: "client-1",
        scope: "",
      });
      const payload = await verifyOAuthAccessToken(token, "client-1");
      expect(payload).toMatchObject({ id: "client:client-1", client_type: "m2m" });
      expect(mockFindUnique).not.toHaveBeenCalled();
    });
  });

  // M2M token 即时失效：client 停用/删除后已签发 token 拒绝验证
  describe("M2M client 状态校验", () => {
    const mockFindClient = prisma.oAuthClient.findUnique as ReturnType<typeof vi.fn>;

    async function signM2mToken(clientId = "client-m2m") {
      return signOAuthAccessToken({
        id: `client:${clientId}`,
        phone: "",
        clientId,
        scope: "",
      });
    }

    beforeEach(() => {
      vi.clearAllMocks();
      invalidateM2mClientCache("client-m2m");
    });

    it("client 存在且活跃时验证通过，并缓存结果（30s 内不重复查库）", async () => {
      mockFindClient.mockResolvedValue({ isActive: true });
      const token = await signM2mToken();
      const payload = await verifyOAuthAccessToken(token, "client-m2m");
      expect(payload).toMatchObject({ id: "client:client-m2m", client_type: "m2m" });
      expect(mockFindClient).toHaveBeenCalledWith({
        where: { clientId: "client-m2m" },
        select: { isActive: true, scopeVersion: true },
      });
      // 第二次验证命中进程内缓存，不再查库
      mockFindClient.mockClear();
      const again = await verifyOAuthAccessToken(token, "client-m2m");
      expect(again).not.toBeNull();
      expect(mockFindClient).not.toHaveBeenCalled();
    });

    it("client 被停用（isActive=false）后已签发 token 立即失效", async () => {
      mockFindClient.mockResolvedValue({ isActive: false });
      const token = await signM2mToken();
      expect(await verifyOAuthAccessToken(token, "client-m2m")).toBeNull();
    });

    it("client 被删除（查不到记录）后已签发 token 立即失效", async () => {
      mockFindClient.mockResolvedValue(null);
      const token = await signM2mToken();
      expect(await verifyOAuthAccessToken(token, "client-m2m")).toBeNull();
    });

    it("invalidateM2mClientCache 后重新查库，停用即时生效（不等缓存 TTL）", async () => {
      mockFindClient.mockResolvedValue({ isActive: true });
      const token = await signM2mToken();
      expect(await verifyOAuthAccessToken(token, "client-m2m")).not.toBeNull();

      // 停用 client 并主动失效缓存（updateOAuthClient/deleteOAuthClient 的路径）
      mockFindClient.mockResolvedValue({ isActive: false });
      invalidateM2mClientCache("client-m2m");
      expect(await verifyOAuthAccessToken(token, "client-m2m")).toBeNull();
    });

    it("用户 token 也校验 client 状态，停用后旧 token 立即失效", async () => {
      mockFindClient.mockResolvedValue({ isActive: true });
      const token = await signOAuthAccessToken({
        id: "user-1",
        phone: "13800138000",
        clientId: "client-m2m",
        scope: "openid",
      });
      const payload = await verifyOAuthAccessToken(token, "client-m2m");
      expect(payload).toMatchObject({ id: "user-1" });
      expect(mockFindClient).toHaveBeenCalled();

      mockFindClient.mockResolvedValue({ isActive: false });
      invalidateM2mClientCache("client-m2m");
      expect(await verifyOAuthAccessToken(token, "client-m2m")).toBeNull();
    });
  });

  // Logout Token 验证仅做验签与 claims 校验，不消费 jti：
  // 同一 logout_token 可能被 RP 重试验证，防重放由 RP 侧（sso-verify）负责
  describe("ID Token（id_token_hint）aud 强制", () => {
    it("requireAudience=true 且未提供 expectedAudience 时应返回 null（不跳过 aud 校验）", async () => {
      const token = await signIdToken({ sub: "user-1", aud: "client-1" });
      expect(await verifyIdToken(token, undefined, { requireAudience: true })).toBeNull();
    });

    it("requireAudience=true 且 aud 匹配时验证通过", async () => {
      const token = await signIdToken({ sub: "user-1", aud: "client-1" });
      const claims = await verifyIdToken(token, "client-1", { requireAudience: true });
      expect(claims?.sub).toBe("user-1");
      expect(claims?.aud).toBe("client-1");
    });

    it("requireAudience=true 且 aud 不匹配时应返回 null（跨 client hint 拒绝）", async () => {
      const token = await signIdToken({ sub: "user-1", aud: "client-1" });
      expect(await verifyIdToken(token, "client-2", { requireAudience: true })).toBeNull();
    });

    it("未要求 requireAudience 时保持既有宽松行为（身份展示场景）", async () => {
      const token = await signIdToken({ sub: "user-1", aud: "client-1" });
      const claims = await verifyIdToken(token);
      expect(claims?.sub).toBe("user-1");
    });
  });

  describe("Logout Token 验证（不消费 jti）", () => {
    async function signTestLogoutToken(jti = "jti-1") {
      return signLogoutToken({
        sub: "user-1",
        aud: "client-1",
        events: { "http://schemas.openid.net/event/backchannel-logout": {} },
        jti,
      });
    }

    it("验签通过并返回 claims", async () => {
      const token = await signTestLogoutToken();
      const claims = await verifyLogoutToken(token, "client-1");
      expect(claims).toMatchObject({ sub: "user-1", aud: "client-1", jti: "jti-1" });
    });

    it("同一 logout_token 重复验证应均成功（jti 不在验证侧消费）", async () => {
      const token = await signTestLogoutToken("jti-retry");
      const first = await verifyLogoutToken(token, "client-1");
      const second = await verifyLogoutToken(token, "client-1");
      expect(first?.jti).toBe("jti-retry");
      expect(second?.jti).toBe("jti-retry");
    });

    it("aud 不匹配应返回 null", async () => {
      const token = await signTestLogoutToken();
      expect(await verifyLogoutToken(token, "other-client")).toBeNull();
    });

    it("携带 nonce 的 logout_token 应返回 null（OIDC Back-Channel Logout 规范禁止 nonce）", async () => {
      // signLogoutToken 不签 nonce，直接用 HS256 对称密钥手工签一个带 nonce 的
      const token = await new SignJWT({
        sub: "user-1",
        aud: "client-1",
        events: { "http://schemas.openid.net/event/backchannel-logout": {} },
        jti: "jti-nonce",
        nonce: "should-not-exist",
        type: "logout_token",
      })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setIssuer(getIssuer())
        .setAudience("client-1")
        .setSubject("user-1")
        .setJti("jti-nonce")
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode(process.env.JWT_LOGOUT_SECRET!));
      expect(await verifyLogoutToken(token, "client-1")).toBeNull();
    });
  });
});
