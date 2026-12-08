import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  verifyWechatExchangeToken,
  releaseWechatExchangeToken,
  resolveWechatBinding,
  issueOAuthTokens,
  userFindFirst,
  oAuthClientFindUnique,
} = vi.hoisted(() => ({
  verifyWechatExchangeToken: vi.fn(),
  releaseWechatExchangeToken: vi.fn(),
  resolveWechatBinding: vi.fn(),
  issueOAuthTokens: vi.fn(),
  userFindFirst: vi.fn(),
  oAuthClientFindUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: userFindFirst },
    oAuthClient: { findUnique: oAuthClientFindUnique },
  },
}));
vi.mock("@/lib/jwt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jwt")>();
  return {
    ...actual,
    verifyWechatExchangeToken,
    releaseWechatExchangeToken,
    signUserToken: vi.fn(),
    signRefreshToken: vi.fn(),
  };
});
vi.mock("@/lib/wechat-binding", () => ({ resolveWechatBinding, issueOAuthTokens }));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));
vi.mock("@/lib/internal-api", () => ({
  verifyInternalApiSignature: vi.fn().mockReturnValue({ project: "advisor" }),
  canonicalizeQuery: vi.fn().mockReturnValue(""),
  isProjectAllowed: vi.fn().mockReturnValue(true),
  isTimestampValid: vi.fn().mockReturnValue(true),
  checkAndRecordNonce: vi.fn().mockResolvedValue(true),
  hashRequestBody: vi.fn().mockResolvedValue("body-hash"),
}));
vi.mock("@/lib/request-body", async () => {
  const actual = await vi.importActual<typeof import("@/lib/request-body")>(
    "@/lib/request-body"
  );
  return {
    ...actual,
    readInternalApiBody: vi.fn(async (request: Request) => request.text()),
  };
});
vi.mock("@/lib/logger", () => ({
  apiConsole: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/auth-logger", () => ({ logAuthEvent: vi.fn() }));

import { POST } from "../route";

function request(body: Record<string, unknown>): NextRequest {
  return new NextRequest("https://nihplod.cn/api/v1/internal/wechat/exchange", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-api-key": "key",
      "x-internal-api-signature": "signature",
      "x-internal-api-timestamp": "1",
      "x-internal-api-nonce": "nonce",
    },
    body: JSON.stringify(body),
  });
}

describe("微信 exchange 两阶段绑定", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADVISOR_OAUTH_CLIENT_ID = "advisor-client";
    delete process.env.ADVISOR_OAUTH_EXCHANGE_SCOPES;
    verifyWechatExchangeToken.mockResolvedValue({
      type: "wechat_exchange",
      openid: "openid-1",
    });
    releaseWechatExchangeToken.mockResolvedValue(undefined);
    userFindFirst.mockResolvedValue(null);
    oAuthClientFindUnique.mockResolvedValue({
      clientId: "advisor-client",
      isActive: true,
      scopes: ["openid", "profile", "phone", "membership"],
      accessTokenTtlSeconds: 28800,
    });
    issueOAuthTokens.mockResolvedValue({
      accessToken: "oauth-at",
      refreshToken: "oauth-rt",
      expiresIn: 28800,
    });
  });

  it("bindingRequired 探测后释放占用，允许携带同一 token 继续绑定", async () => {
    const res = await POST(request({ wechatExchangeToken: "exchange-1" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.bindingRequired).toBe(true);
    expect(releaseWechatExchangeToken).toHaveBeenCalledWith("exchange-1");
  });

  it("绑定业务失败时释放占用，允许修正验证码后重试", async () => {
    resolveWechatBinding.mockResolvedValue({
      success: false,
      code: "INVALID_CODE",
      message: "验证码错误",
    });
    const res = await POST(
      request({
        wechatExchangeToken: "exchange-2",
        phone: "13800138000",
        code: "123456",
      })
    );

    expect(res.status).toBe(400);
    expect(releaseWechatExchangeToken).toHaveBeenCalledWith("exchange-2");
  });

  it("绑定成功后保持已消费状态，不释放 token", async () => {
    resolveWechatBinding.mockResolvedValue({
      success: true,
      data: {
        user: { id: "user-1", phone: "13800138000", nickname: null, avatar: null },
        accessToken: "at",
        refreshToken: "rt",
        passwordGenerated: false,
        message: "绑定成功",
      },
    });
    const res = await POST(
      request({
        wechatExchangeToken: "exchange-3",
        phone: "13800138000",
        code: "123456",
      })
    );

    expect(res.status).toBe(200);
    expect(releaseWechatExchangeToken).not.toHaveBeenCalled();
  });

  it("传入 oauthClientId 时把 OAuth 签发参数传给绑定流程", async () => {
    resolveWechatBinding.mockResolvedValue({
      success: true,
      data: {
        user: { id: "user-1", phone: "13800138000", nickname: null, avatar: null },
        accessToken: "oauth-at",
        refreshToken: "oauth-rt",
        expiresIn: 28800,
        passwordGenerated: false,
        message: "绑定成功",
      },
    });
    const res = await POST(
      request({
        wechatExchangeToken: "exchange-4",
        phone: "13800138000",
        code: "123456",
        oauthClientId: "advisor-client",
      })
    );

    expect(res.status).toBe(200);
    expect(oAuthClientFindUnique).toHaveBeenCalledWith({
      where: { clientId: "advisor-client" },
      select: {
        clientId: true,
        isActive: true,
        scopes: true,
        accessTokenTtlSeconds: true,
      },
    });
    expect(resolveWechatBinding).toHaveBeenCalledWith(
      expect.objectContaining({
        oauth: {
          clientId: "advisor-client",
          scope: "openid profile phone membership",
          accessTokenTtlSeconds: 28800,
        },
      })
    );
  });

  it("未配置 ADVISOR_OAUTH_CLIENT_ID 时拒绝签发 OAuth token", async () => {
    delete process.env.ADVISOR_OAUTH_CLIENT_ID;

    const res = await POST(
      request({
        wechatExchangeToken: "exchange-5",
        oauthClientId: "advisor-client",
      })
    );
    const data = await res.json();

    expect(res.status).toBe(500);
    expect(data.error.code).toBe("OAUTH_CLIENT_NOT_CONFIGURED");
  });

  it("拒绝非白名单 OAuth client", async () => {
    const res = await POST(
      request({
        wechatExchangeToken: "exchange-6",
        oauthClientId: "other-client",
      })
    );
    const data = await res.json();

    expect(res.status).toBe(403);
    expect(data.error.code).toBe("OAUTH_CLIENT_NOT_ALLOWED");
    expect(oAuthClientFindUnique).not.toHaveBeenCalled();
  });

  it("ADVISOR_OAUTH_EXCHANGE_SCOPES 收窄签发 scope", async () => {
    process.env.ADVISOR_OAUTH_EXCHANGE_SCOPES = "openid profile";
    resolveWechatBinding.mockResolvedValue({
      success: true,
      data: {
        user: { id: "user-1", phone: "13800138000", nickname: null, avatar: null },
        accessToken: "oauth-at",
        refreshToken: "oauth-rt",
        expiresIn: 28800,
        passwordGenerated: false,
        message: "绑定成功",
      },
    });

    const res = await POST(
      request({
        wechatExchangeToken: "exchange-7",
        phone: "13800138000",
        code: "123456",
        oauthClientId: "advisor-client",
      })
    );

    expect(res.status).toBe(200);
    expect(resolveWechatBinding).toHaveBeenCalledWith(
      expect.objectContaining({
        oauth: {
          clientId: "advisor-client",
          scope: "openid profile",
          accessTokenTtlSeconds: 28800,
        },
      })
    );
  });
});
