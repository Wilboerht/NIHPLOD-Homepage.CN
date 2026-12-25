/**
 * OAuth UserInfo 端点单元测试
 * GET /api/oauth/userinfo
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// === Mock ratelimit ===
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

// === Mock token-blacklist ===
const mockIsBlacklisted = vi.fn();
vi.mock("@/lib/token-blacklist", () => ({
  isTokenBlacklisted: (...args: unknown[]) => mockIsBlacklisted(...args),
}));

// === Mock jwt（verifyOAuthAccessToken）===
const mockVerifyOAuthAccessToken = vi.fn();
vi.mock("@/lib/jwt", () => ({
  verifyOAuthAccessToken: (...args: unknown[]) => mockVerifyOAuthAccessToken(...args),
}));

// === Mock sso-audit ===
vi.mock("@/lib/sso-audit", () => ({
  recordSsoEvent: vi.fn(),
  scheduleSsoEvent: vi.fn(),
}));

// === Mock logger ===
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// === Mock prisma ===
const mockUserFindUnique = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    $transaction: async (...args: unknown[]) => {
      const callback = args[0] as (tx: unknown) => Promise<unknown>;
      return callback({ user: { update: (...args: unknown[]) => mockUserUpdate(...args) } });
    },
  },
}));

vi.mock("@/lib/avatar-assets", () => ({
  prepareAvatarReplacement: vi.fn().mockResolvedValue({ previousAvatar: null }),
}));

// === Mock profile-webhook ===
const mockSendProfileUpdateWebhook = vi.fn();
vi.mock("@/lib/profile-webhook", () => ({
  sendProfileUpdateWebhook: (...args: unknown[]) => mockSendProfileUpdateWebhook(...args),
  normalizeGender: (g: string | null | undefined) => (g === "male" || g === "female" ? g : null),
}));

// === Mock nickname-audit ===
const mockAuditNicknameBlocked = vi.fn();
const mockAuditNicknameChange = vi.fn();
vi.mock("@/lib/nickname-audit", () => ({
  auditNicknameBlocked: (...args: unknown[]) => mockAuditNicknameBlocked(...args),
  auditNicknameChange: (...args: unknown[]) => mockAuditNicknameChange(...args),
}));

// === Mock OAuth CORS（避免测试依赖真实数据库查询 redirectUris）===
vi.mock("@/lib/oauth-cors", () => ({
  getOAuthCorsHeaders: vi.fn().mockResolvedValue({}),
}));

// === Mock next/cache（revalidateTag 在测试环境无 request store，会抛错）===
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

import { GET, PATCH, PUT } from "../userinfo/route";

describe("GET /api/oauth/userinfo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsBlacklisted.mockReturnValue(false);
    // 默认 token 验证失败（401 路径）
    mockVerifyOAuthAccessToken.mockResolvedValue(null);
  });

  it("缺少 Authorization header 应返回 401", async () => {
    const req = new Request("http://localhost/api/oauth/userinfo");
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("invalid_token");
  });

  it("Authorization header 格式错误（非 Bearer）应返回 401", async () => {
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Basic dGVzdDp0ZXN0" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(401);
  });

  it("Bearer token 为空应返回 401", async () => {
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer " },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(401);
  });

  it("token 无效（JWT 签名错误）应返回 401", async () => {
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer invalid.token.here" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(401);
  });

  it("用户被黑名单应返回 403 并携带 WWW-Authenticate 头", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid",
    });
    mockIsBlacklisted.mockReturnValue({ reason: "banned" });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("account_disabled");
    // RFC 6750：错误响应必须携带 WWW-Authenticate 头
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("M2M token（显式 client_type=m2m claim）应仅返回 sub", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "client:test-client",
      client_id: "test-client",
      client_type: "m2m",
      scope: "",
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer m2m-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ sub: "client:test-client" });
  });

  it("scope 含 phone 时同时返回 phone（兼容保留）与标准 claim phone_number（均脱敏）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid phone",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: "测试用户",
      avatar: null,
      birthday: null,
      status: "ACTIVE",
      membershipLevel: "REGULAR",
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.phone).toBe("138****1234");
    expect(body.phone_number).toBe("138****1234");
    expect(body.nickname).toBeUndefined();
    expect(body.birthday).toBeUndefined();
  });

  it("scope 含 profile 时返回 has_password 与 account_created_at", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: "测试用户",
      avatar: null,
      birthday: null,
      gender: "female",
      status: "ACTIVE",
      membershipLevel: "GOLD",
      password: "hashed-password",
      createdAt: new Date("2024-03-01T08:00:00.000Z"),
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.has_password).toBe(true);
    expect(body.account_created_at).toBe("2024-03-01T08:00:00.000Z");
    expect(body.gender).toBe("female");
  });

  it("scope 含 birthday 时返回 ISO 8601 格式生日", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid birthday",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: null,
      avatar: null,
      birthday: new Date("1990-05-20T00:00:00.000Z"),
      status: "ACTIVE",
      membershipLevel: "REGULAR",
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.birthday).toBe("1990-05-20T00:00:00.000Z");
    expect(body.phone).toBeUndefined();
    expect(body.phone_number).toBeUndefined();
  });

  it("scope 含 birthday 但用户未设置生日时返回 null", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid birthday",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: null,
      avatar: null,
      birthday: null,
      status: "ACTIVE",
      membershipLevel: "REGULAR",
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.birthday).toBeNull();
  });

  it("scope 含 membership 时返回等级、累计消费与积分兑礼率", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid membership",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: null,
      avatar: null,
      birthday: null,
      status: "ACTIVE",
      membershipLevel: "GOLD",
      totalSpent: 6800,
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.membership_level).toBe("GOLD");
    expect(body.total_spent).toBe(6800);
    expect(body.points_redeem_rate).toBe(1.3);
  });

  it("普通档 scope 含 membership 时兑礼率为 null（不可兑礼，仅累积积分）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid membership",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: null,
      avatar: null,
      birthday: null,
      status: "ACTIVE",
      membershipLevel: "REGULAR",
      totalSpent: 0,
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.membership_level).toBe("REGULAR");
    expect(body.total_spent).toBe(0);
    expect(body.points_redeem_rate).toBeNull();
  });

  it("scope 不含 membership 时不返回 total_spent", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile",
    });
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      phone: "13812341234",
      nickname: "测试用户",
      avatar: null,
      birthday: null,
      status: "ACTIVE",
      membershipLevel: "SILVER",
      totalSpent: 1200,
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req as unknown as NextRequest);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total_spent).toBeUndefined();
    expect(body.membership_level).toBeUndefined();
  });
});

describe("PATCH /api/oauth/userinfo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsBlacklisted.mockReturnValue(false);
    // 默认 token 验证失败（401 路径）
    mockVerifyOAuthAccessToken.mockResolvedValue(null);
    mockSendProfileUpdateWebhook.mockResolvedValue(undefined);
    mockAuditNicknameBlocked.mockResolvedValue(undefined);
    mockAuditNicknameChange.mockResolvedValue(undefined);
    // 生日首次设置的条件写认领默认成功（并发场景单独覆盖）
    mockUserUpdateMany.mockResolvedValue({ count: 1 });
  });

  function patchRequest(body: unknown, token = "valid-token") {
    return new Request("http://localhost/api/oauth/userinfo", {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }) as unknown as NextRequest;
  }

  it("缺少 Authorization header 应返回 401", async () => {
    const req = new Request("http://localhost/api/oauth/userinfo", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nickname: "新昵称" }),
    });
    const res = await PATCH(req as unknown as NextRequest);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("invalid_token");
  });

  it("scope 不含 profile:write 应返回 403 insufficient_scope", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile",
    });
    const res = await PATCH(patchRequest({ nickname: "新昵称" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("insufficient_scope");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("PUT 为小程序兼容别名：与 PATCH 同一鉴权链路（缺 profile:write 同样 403）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "wechat-mp-points",
      scope: "openid profile",
    });
    const req = new Request("http://localhost/api/oauth/userinfo", {
      method: "PUT",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nickname: "新昵称" }),
    });
    const res = await PUT(req as unknown as NextRequest);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("insufficient_scope");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("M2M token 应返回 403（无用户身份，不支持资料修改）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "client:test-client",
      client_id: "test-client",
      client_type: "m2m",
      scope: "profile:write",
    });
    const res = await PATCH(patchRequest({ nickname: "新昵称" }));
    expect(res.status).toBe(403);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("参数校验失败（昵称超过 20 字）应返回 400", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    const res = await PATCH(patchRequest({ nickname: "x".repeat(21) }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("invalid_request");
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("昵称命中本地违规词表应返回 400 invalid_request 并写审计", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    const res = await PATCH(patchRequest({ nickname: "色情" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("invalid_request");
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockAuditNicknameBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        source: "oauth_userinfo",
        reason: "banned",
        category: "porn",
      })
    );
  });

  it("生日已锁定后修改应返回 403 birthday_locked", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: new Date("1990-05-20T00:00:00.000Z"),
      birthdayLocked: true,
      status: "ACTIVE",
    });
    const res = await PATCH(patchRequest({ birthday: "1995-01-01" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("birthday_locked");
    expect(body.error_description).toBe("生日已设置过，如需修改请联系客服");
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("成功更新资料：返回更新后的 profile claims 并触发 webhook", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      birthdayLocked: false,
      status: "ACTIVE",
    });
    mockUserUpdate.mockResolvedValue({
      id: "user-1",
      nickname: "新昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });

    const res = await PATCH(patchRequest({ nickname: "新昵称", gender: "female" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    // 按 token scope 裁剪：有 profile 无 birthday → 返回 profile 字段、不含 birthday
    expect(body.sub).toBe("user-1");
    expect(body.nickname).toBe("新昵称");
    // 未自定义头像：回退默认头像的绝对 URL（SSO 输出口径，子项目跨域可加载）
    expect(body.avatar).toMatch(/\/images\/default-avatar-warm\.svg$/);
    expect(body.gender).toBe("female");
    expect(body.birthday).toBeUndefined();

    // 昵称实际变更 → 触发 profile_update webhook（快照为变更后的公开资料，含性别）
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith("user-1", {
      nickname: "新昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });
  });

  it("仅 profile:write（无 profile/birthday 读权限）：响应不回显任何资料字段", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      birthdayLocked: false,
      status: "ACTIVE",
    });
    mockUserUpdate.mockResolvedValue({
      id: "user-1",
      nickname: "新昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });

    const res = await PATCH(patchRequest({ nickname: "新昵称" }));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toEqual({ sub: "user-1" });
  });

  it("首次设置生日成功：写入锁定标记并触发 webhook", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      birthdayLocked: false,
      status: "ACTIVE",
    });
    mockUserUpdate.mockResolvedValue({
      id: "user-1",
      nickname: "旧昵称",
      avatar: null,
      birthday: new Date("1990-05-20T00:00:00.000Z"),
      gender: null,
    });

    const res = await PATCH(patchRequest({ birthday: "1990-05-20" }));
    expect(res.status).toBe(200);
    // 首次设置生日：通过条件写认领（updateMany）写入并锁定，防并发双设置
    expect(mockUserUpdateMany).toHaveBeenCalledWith({
      where: { id: "user-1", birthday: null, birthdayLocked: false },
      data: { birthday: new Date("1990-05-20T00:00:00.000Z"), birthdayLocked: true },
    });
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith("user-1", {
      nickname: "旧昵称",
      avatar: null,
      birthday: "1990-05-20T00:00:00.000Z",
      gender: null,
    });
  });

  it("资料无实际变更时不触发 webhook", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      birthdayLocked: false,
      status: "ACTIVE",
      gender: "male",
    });
    mockUserUpdate.mockResolvedValue({
      id: "user-1",
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      gender: "male",
    });

    // 提交与现状完全一致的资料（含性别），无任何字段实际变更
    const res = await PATCH(patchRequest({ gender: "male" }));
    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).not.toHaveBeenCalled();
  });

  it("仅变更性别也触发 webhook（快照含新性别）", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "test-client",
      scope: "openid profile profile:write",
    });
    mockUserFindUnique.mockResolvedValue({
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      birthdayLocked: false,
      status: "ACTIVE",
      gender: null,
    });
    mockUserUpdate.mockResolvedValue({
      id: "user-1",
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });

    const res = await PATCH(patchRequest({ gender: "female" }));
    expect(res.status).toBe(200);
    expect(mockSendProfileUpdateWebhook).toHaveBeenCalledWith("user-1", {
      nickname: "旧昵称",
      avatar: null,
      birthday: null,
      gender: "female",
    });
  });
});
