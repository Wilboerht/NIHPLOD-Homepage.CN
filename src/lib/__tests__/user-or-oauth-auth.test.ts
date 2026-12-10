import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyUserToken = vi.fn();
const mockVerifyOAuthAccessToken = vi.fn();
const mockGetConsentStatus = vi.fn();
const mockFindUser = vi.fn();

vi.mock("@/lib/jwt", () => ({
  verifyToken: vi.fn(),
  verifyUserToken: (...args: unknown[]) => mockVerifyUserToken(...args),
  verifyOAuthAccessToken: (...args: unknown[]) => mockVerifyOAuthAccessToken(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockFindUser(...args),
    },
  },
}));
vi.mock("@/lib/consent-status", () => ({
  getConsentStatus: (...args: unknown[]) => mockGetConsentStatus(...args),
}));
vi.mock("@/lib/token-blacklist", () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/consent-route-policy", () => ({
  userRouteRequiresConsent: vi.fn().mockReturnValue(true),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(() => new Response(null, { status: 403 })),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn(),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));
vi.mock("@/lib/admin-permissions", () => ({
  resolveAdminPermissions: vi.fn(),
}));

import { withUserOrOAuthAuth } from "@/lib/auth";

function request(headers: Record<string, string> = {}, method = "GET") {
  return new NextRequest("https://nihplod.cn/api/advisor/chat", { method, headers });
}

function okHandler() {
  return vi.fn(async (_request: NextRequest, user: { id: string }) =>
    Response.json({ success: true, data: { userId: user.id } })
  );
}

function activeUser() {
  return { status: "ACTIVE" };
}

describe("withUserOrOAuthAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUser.mockResolvedValue(activeUser());
    mockGetConsentStatus.mockResolvedValue({ required: false });
  });

  it("小程序 Bearer：接受用户态 OAuth access token", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: true })(
      request({ authorization: "Bearer mp-token" })
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][1].id).toBe("user-mp");
  });

  it("小程序 Bearer：拒绝 client_credentials（M2M）token", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "client:m2m",
      type: "access_token",
      client_id: "server-to-server",
      client_type: "m2m",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({ authorization: "Bearer m2m-token" })
    );
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("小程序 Bearer：拒绝 DPoP 绑定 token（本层不校验 proof）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
      cnf: { jkt: "thumbprint" },
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({ authorization: "Bearer dpop-token" })
    );
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("小程序 Bearer：无效 token 返回 401", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue(null);
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({ authorization: "Bearer bad-token" })
    );
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("小程序 Bearer：要求 scope 时缺失返回 403 OAUTH_SCOPE_MISSING", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
      scope: "openid profile",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, {
      requireLegalConsent: false,
      requiredOAuthScope: "membership",
    })(request({ authorization: "Bearer mp-token" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("OAUTH_SCOPE_MISSING");
    expect(handler).not.toHaveBeenCalled();
  });

  it("小程序 Bearer：scope 满足时放行", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
      scope: "openid profile membership",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, {
      requireLegalConsent: false,
      requiredOAuthScope: "membership",
    })(request({ authorization: "Bearer mp-token" }));
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("小程序 Bearer：client 不在白名单返回 403 OAUTH_CLIENT_FORBIDDEN", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "third-party-client",
      scope: "openid profile membership",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, {
      requireLegalConsent: false,
      allowedOAuthClientIds: ["wechat-mp-skin"],
    })(request({ authorization: "Bearer mp-token" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("OAUTH_CLIENT_FORBIDDEN");
    expect(handler).not.toHaveBeenCalled();
  });

  it("同时带 Cookie 与 Bearer 时按 Bearer 身份处理（不混用）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
    });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({
        authorization: "Bearer mp-token",
        cookie: "__Host-user_token=web-token",
      })
    );
    expect(res.status).toBe(200);
    expect(handler.mock.calls[0][1].id).toBe("user-mp");
    expect(mockVerifyUserToken).not.toHaveBeenCalled();
  });

  it("小程序 Bearer：账号被禁返回 403 ACCOUNT_DISABLED", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
    });
    mockFindUser.mockResolvedValue({ status: "BANNED" });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({ authorization: "Bearer mp-token" })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("ACCOUNT_DISABLED");
    expect(handler).not.toHaveBeenCalled();
  });

  it("浏览器 Cookie：沿用会话 token 鉴权", async () => {
    mockVerifyUserToken.mockResolvedValue({ id: "user-web", type: "user" });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: false })(
      request({ cookie: "__Host-user_token=web-token" })
    );
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0][1].id).toBe("user-web");
  });

  it("要求法律同意但未同意时返回 403 CONSENT_REQUIRED", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-mp",
      type: "access_token",
      client_id: "wechat-mp-skin",
    });
    mockGetConsentStatus.mockResolvedValue({ required: true, missing: ["PRIVACY"] });
    const handler = okHandler();
    const res = await withUserOrOAuthAuth(handler, { requireLegalConsent: true })(
      request({ authorization: "Bearer mp-token" })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("CONSENT_REQUIRED");
    expect(handler).not.toHaveBeenCalled();
  });
});
