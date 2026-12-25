/**
 * GET /api/auth/wechat/callback 路由测试（子站 exchange token Referer 泄露面）
 * 覆盖：重定向到子站且 URL query 携带一次性 exchange token 时，
 *       302 响应必须带 Referrer-Policy: no-referrer，
 *       防止浏览器跳转向子站第三方资源时通过 Referer 泄露含 token 的完整 URL
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockTxUserUpdate = vi.hoisted(() => vi.fn());
const mockPrepareAvatarReplacement = vi.hoisted(() => vi.fn());
const mockMirrorSocialAvatar = vi.hoisted(() => vi.fn());
const mockDiscardMirroredAvatar = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    oAuthClient: { findMany: vi.fn() },
    user: { findFirst: vi.fn() },
    $transaction: vi.fn((cb: (tx: unknown) => unknown) =>
      cb({ user: { update: mockTxUserUpdate } })
    ),
  },
}));

vi.mock("@/lib/jwt", () => ({
  signUserToken: vi.fn().mockResolvedValue("access-token"),
  signRefreshToken: vi.fn().mockResolvedValue("refresh-token"),
  signWechatBindToken: vi.fn().mockResolvedValue("bind-token"),
  signWechatExchangeToken: vi.fn().mockResolvedValue("exchange-token"),
}));

vi.mock("@/lib/wechat", () => ({
  getWechatOAuthToken: vi.fn().mockResolvedValue({
    accessToken: "wx-access-token",
    openid: "openid-123",
  }),
  getWechatUserInfo: vi.fn().mockResolvedValue({
    openid: "openid-123",
    unionid: "unionid-123",
    nickname: "微信用户",
    headimgurl: "https://example.com/avatar.png",
  }),
}));

vi.mock("@/lib/auth-security", () => ({
  saveRefreshToken: vi.fn().mockResolvedValue(undefined),
  extractDeviceInfo: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/external-identity", () => ({
  upsertIdentity: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/avatar-assets", () => ({
  prepareAvatarReplacement: mockPrepareAvatarReplacement,
}));

vi.mock("@/lib/social-avatar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/social-avatar")>();
  return {
    ...actual,
    mirrorSocialAvatarForLogin: mockMirrorSocialAvatar,
    discardMirroredAvatar: mockDiscardMirroredAvatar,
  };
});

vi.mock("@/lib/auth", () => ({
  checkUserStatus: vi.fn().mockResolvedValue({ valid: true }),
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/client-ip", () => ({
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

vi.mock("@/lib/auth-logger", () => ({
  logAuthEvent: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const mockAuditNicknameBlocked = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/nickname-audit", () => ({
  auditNicknameBlocked: (...args: unknown[]) => mockAuditNicknameBlocked(...args),
}));

import { prisma } from "@/lib/prisma";
import { getWechatUserInfo } from "@/lib/wechat";
import { signWechatExchangeToken } from "@/lib/jwt";
import { WECHAT_NONCE_COOKIE_NAME } from "@/types/auth";
import { GET } from "@/app/api/auth/wechat/callback/route";

const mockOAuthClientFindMany = prisma.oAuthClient.findMany as ReturnType<typeof vi.fn>;
const mockUserFindFirst = prisma.user.findFirst as ReturnType<typeof vi.fn>;
const mockGetWechatUserInfo = getWechatUserInfo as ReturnType<typeof vi.fn>;
const mockSignWechatExchangeToken = signWechatExchangeToken as ReturnType<typeof vi.fn>;

const NONCE = "nonce-1";
const SUBSITE = "https://sub.example.com";

function createRequest(callback: string = SUBSITE): NextRequest {
  const state = Buffer.from(JSON.stringify({ nonce: NONCE, type: "open", callback })).toString(
    "base64url"
  );
  const url = new URL("/api/auth/wechat/callback", "http://localhost:3000");
  url.searchParams.set("code", "wx-code");
  url.searchParams.set("state", state);
  return new NextRequest(url, {
    method: "GET",
    headers: { cookie: `${WECHAT_NONCE_COOKIE_NAME}=${NONCE}` },
  } as never);
}

describe("GET /api/auth/wechat/callback 子站 exchange token 重定向", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTxUserUpdate.mockResolvedValue({});
    mockDiscardMirroredAvatar.mockResolvedValue(undefined);
    // 子站域名在 OAuth client 白名单内（防开放重定向校验通过）
    mockOAuthClientFindMany.mockResolvedValue([{ redirectUris: [`${SUBSITE}/cb`] }]);
  });

  it("state 校验失败：error message 单次编码，前端可直接得到中文（防双重编码乱码）", async () => {
    const state = Buffer.from(
      JSON.stringify({ nonce: NONCE, type: "open", callback: SUBSITE })
    ).toString("base64url");
    const url = new URL("/api/auth/wechat/callback", "http://localhost:3000");
    url.searchParams.set("code", "wx-code");
    url.searchParams.set("state", state);
    const request = new NextRequest(url, {
      method: "GET",
      headers: { cookie: `${WECHAT_NONCE_COOKIE_NAME}=wrong-nonce` },
    } as never);

    const res = await GET(request);

    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    const parsed = new URL(location as string);
    expect(parsed.searchParams.get("code")).toBe("INVALID_STATE");
    // URLSearchParams 会自动解码一次；若服务端再次 encodeURIComponent，这里将是 %E6%8A%80… 乱码
    expect(parsed.searchParams.get("message")).toBe("授权状态验证失败，请重试");
  });

  it("已有账户直接登录：302 携带 exchange token，且带 Referrer-Policy: no-referrer", async () => {
    mockUserFindFirst.mockResolvedValue({
      id: "user-1",
      phone: "13800138000",
      wechatUnionId: "unionid-123",
      nickname: "用户",
      avatar: null,
    });

    const res = await GET(createRequest());

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.origin).toBe(SUBSITE);
    expect(location.searchParams.get("wechat_auth")).toBe("success");
    const hash = new URLSearchParams(location.hash.slice(1));
    expect(hash.get("wechat_exchange_token")).toBe("exchange-token");
    // 关键断言：禁止通过 Referer 向子站第三方资源泄露含 token 的 URL
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("镜像期间出现自定义头像时保留新头像并丢弃镜像", async () => {
    const customAvatar = "/uploads/avatars/custom.webp";
    const mirrored = { url: "/uploads/avatars/mirrored.webp" };
    mockUserFindFirst.mockResolvedValue({
      id: "user-1",
      phone: "13800138000",
      wechatUnionId: "unionid-123",
      nickname: "用户",
      avatar: null,
    });
    mockMirrorSocialAvatar.mockResolvedValue(mirrored);
    mockPrepareAvatarReplacement.mockImplementation(
      async (_tx: unknown, params: { shouldApply: (current: string | null) => boolean }) => ({
        previousAvatar: customAvatar,
        applied: params.shouldApply(customAvatar),
      })
    );

    const res = await GET(createRequest());

    expect(res.status).toBe(302);
    expect(mockTxUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ avatar: customAvatar }) })
    );
    expect(mockDiscardMirroredAvatar).toHaveBeenCalledWith(mirrored);
  });

  it("新用户需绑定：302 携带 exchange token，且带 Referrer-Policy: no-referrer", async () => {
    mockUserFindFirst.mockResolvedValue(null);

    const res = await GET(createRequest());

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.origin).toBe(SUBSITE);
    expect(location.searchParams.get("wechat_auth")).toBe("binding_required");
    const hash = new URLSearchParams(location.hash.slice(1));
    expect(hash.get("wechat_exchange_token")).toBe("exchange-token");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("第三方昵称命中违规词：不写入 exchange token，并写审计", async () => {
    mockUserFindFirst.mockResolvedValue(null);
    mockGetWechatUserInfo.mockResolvedValueOnce({
      openid: "openid-123",
      unionid: "unionid-123",
      nickname: "色情",
      headimgurl: "https://example.com/avatar.png",
    });

    const res = await GET(createRequest());

    expect(res.status).toBe(302);
    expect(mockSignWechatExchangeToken).toHaveBeenCalledWith(
      expect.objectContaining({ nickname: undefined })
    );
    expect(mockAuditNicknameBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "wechat_callback",
        reason: "banned",
        category: "porn",
      })
    );
  });

  it("官网场景（非子站）：不设 exchange token，无需 Referrer-Policy", async () => {
    mockUserFindFirst.mockResolvedValue({
      id: "user-1",
      phone: "13800138000",
      wechatUnionId: "unionid-123",
      nickname: "用户",
      avatar: null,
    });
    // 不在白名单的域名回退默认官网域名（防开放重定向），不再走子站 exchange token 通道
    const res = await GET(createRequest("https://evil-not-whitelisted.example.com"));

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.searchParams.get("wechat_exchange_token")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBeNull();
  });
});
