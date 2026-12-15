import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  recordLoginAttempt,
  checkAccountLockout,
  clearLoginAttempts,
  DEFAULT_BRUTE_FORCE_CONFIG,
  saveRefreshToken,
  atomicallyRotateRefreshToken,
  revokeRefreshToken,
  revokeOAuthRefreshTokensForUser,
  extractDeviceInfo,
  cleanupRevokedSessionsAndTokens,
  cleanupRevokedUserConsents,
} from "@/lib/auth-security";

// 模拟 sso-audit，避免审计写入真实数据库
vi.mock("@/lib/sso-audit", () => ({
  recordSsoEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/backchannel-logout", () => ({
  sendBackchannelLogout: vi.fn().mockResolvedValue(undefined),
}));

// 模拟 prisma 模块，避免连接真实数据库
vi.mock("@/lib/prisma", () => {
  const mockLoginAttempt = {
    count: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  };

  const mockRefreshToken = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn(),
  };

  const mockUser = {
    findUnique: vi.fn(),
  };

  const mockOAuthSession = {
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  };

  const mockUserConsent = {
    deleteMany: vi.fn(),
  };

  return {
    prisma: {
      loginAttempt: mockLoginAttempt,
      refreshToken: mockRefreshToken,
      user: mockUser,
      oAuthSession: mockOAuthSession,
      userConsent: mockUserConsent,
      $transaction: vi.fn(),
    },
  };
});

// 动态导入 prisma 以访问模拟对象
async function getMockLoginAttempt() {
  const { prisma } = await import("../prisma");
  return prisma.loginAttempt as unknown as {
    count: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
}

async function getMockRefreshToken() {
  const { prisma } = await import("../prisma");
  return prisma.refreshToken as unknown as {
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
}

async function getMockUser() {
  const { prisma } = await import("../prisma");
  return prisma.user as unknown as {
    findUnique: ReturnType<typeof vi.fn>;
  };
}

async function getMockOAuthSession() {
  const { prisma } = await import("../prisma");
  return prisma.oAuthSession as unknown as {
    updateMany: ReturnType<typeof vi.fn>;
    deleteMany: ReturnType<typeof vi.fn>;
  };
}

async function getMockUserConsent() {
  const { prisma } = await import("../prisma");
  return prisma.userConsent as unknown as {
    deleteMany: ReturnType<typeof vi.fn>;
  };
}

function createMockRequest(headers: Record<string, string | null> = {}) {
  return {
    headers: {
      get: (key: string) => headers[key] ?? null,
    },
  } as unknown as import("next/server").NextRequest;
}

describe("auth-security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("recordLoginAttempt", () => {
    it("应创建一条失败登录记录", async () => {
      process.env.TRUST_PROXY = "true";
      const mock = await getMockLoginAttempt();
      mock.create.mockResolvedValueOnce({});

      await recordLoginAttempt(
        "13800138000",
        false,
        createMockRequest({
          "x-forwarded-for": "1.2.3.4",
          "user-agent": "TestAgent",
        }),
        "password_incorrect",
        "password"
      );

      expect(mock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "password",
            success: false,
            reason: "password_incorrect",
            ipAddress: "1.2.3.4",
            userAgent: "TestAgent",
          }),
        })
      );
    });

    it("成功登录时 reason 应为 null", async () => {
      const mock = await getMockLoginAttempt();
      mock.create.mockResolvedValueOnce({});

      await recordLoginAttempt("13800138000", true, createMockRequest(), undefined, "password");

      expect(mock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            identifier: expect.any(String),
            success: true,
            reason: null,
          }),
        })
      );
    });

    it("传入 userId 时应写入账号维度关联（登录历史按账号聚合）", async () => {
      const mock = await getMockLoginAttempt();
      mock.create.mockResolvedValueOnce({});

      await recordLoginAttempt(
        "13800138000",
        true,
        createMockRequest(),
        undefined,
        "sms",
        "user-1"
      );

      expect(mock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: "user-1" }),
        })
      );
    });

    it("未传入 userId 时写入 null（失败尝试/未知用户）", async () => {
      const mock = await getMockLoginAttempt();
      mock.create.mockResolvedValueOnce({});

      await recordLoginAttempt("13800138000", false, createMockRequest(), "code_invalid", "sms");

      expect(mock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: null }),
        })
      );
    });
  });

  describe("checkAccountLockout", () => {
    const failuresAgo = (minutes: number[]) =>
      [...minutes]
        .sort((a, b) => a - b)
        .map((minutesAgo) => ({
          createdAt: new Date(Date.now() - minutesAgo * 60 * 1000),
        }));

    it("失败次数未达阈值时不应锁定", async () => {
      const mock = await getMockLoginAttempt();
      mock.findMany.mockResolvedValueOnce(failuresAgo([1, 2, 3, 4]));

      const result = await checkAccountLockout("13800138000");

      expect(result.locked).toBe(false);
    });

    it("失败次数达到阈值时应锁定账户", async () => {
      const mock = await getMockLoginAttempt();
      mock.findMany.mockResolvedValueOnce(failuresAgo([0, 1, 2, 3, 4]));

      const result = await checkAccountLockout("13800138000", DEFAULT_BRUTE_FORCE_CONFIG);

      expect(result.locked).toBe(true);
      expect(result.remainingMinutes).toBeGreaterThan(0);
    });

    it("锁定时间过期后应允许登录", async () => {
      const mock = await getMockLoginAttempt();
      mock.findMany.mockResolvedValueOnce(failuresAgo([60, 61, 62, 63, 64]));

      const result = await checkAccountLockout("13800138000", DEFAULT_BRUTE_FORCE_CONFIG);

      expect(result.locked).toBe(false);
    });

    it("早期失败滑出窗口后锁定不会被提前解除", async () => {
      const mock = await getMockLoginAttempt();
      mock.findMany.mockResolvedValueOnce(failuresAgo([30, 23, 16, 9, 2]));

      const result = await checkAccountLockout("13800138000", DEFAULT_BRUTE_FORCE_CONFIG);

      expect(result.locked).toBe(true);
    });
  });

  describe("clearLoginAttempts", () => {
    it("应删除指定标识的登录尝试记录", async () => {
      const mock = await getMockLoginAttempt();
      mock.deleteMany.mockResolvedValueOnce({ count: 5 });

      await clearLoginAttempts("13800138000");

      expect(mock.deleteMany).toHaveBeenCalledWith({
        where: { identifier: expect.any(String) },
      });
    });
  });

  describe("saveRefreshToken", () => {
    it("应创建新的 Refresh Token", async () => {
      const { prisma } = await import("../prisma");
      const mock = await getMockRefreshToken();
      mock.findMany.mockResolvedValueOnce([]);
      mock.create.mockResolvedValueOnce({ id: "rt-1" });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      await saveRefreshToken("user-1", "token-1", new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), {
        deviceName: "Test Device",
        ipAddress: "1.2.3.4",
        userAgent: "TestAgent",
      });

      expect(mock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: "user-1",
            deviceName: "Test Device",
            ipAddress: "1.2.3.4",
          }),
        })
      );
    });

    it("同一设备应更新旧 Token", async () => {
      const { prisma } = await import("../prisma");
      const mock = await getMockRefreshToken();
      mock.findMany.mockResolvedValueOnce([
        {
          id: "rt-1",
          deviceName: "Test Device",
          deviceInfo: "TestAgent",
          ipAddress: "1.2.3.4",
          userAgent: "TestAgent",
          createdAt: new Date(),
        },
      ]);
      mock.update.mockResolvedValueOnce({ id: "rt-1" });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      await saveRefreshToken("user-1", "token-2", new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), {
        deviceName: "Test Device",
        ipAddress: "1.2.3.4",
        userAgent: "TestAgent",
      });

      expect(mock.update).toHaveBeenCalled();
      expect(mock.create).not.toHaveBeenCalled();
    });

    it("OAuth 相同 UA 的多次授权仍创建独立 token 和 sid", async () => {
      const { prisma } = await import("../prisma");
      const mock = await getMockRefreshToken();
      mock.findMany.mockResolvedValueOnce([
        {
          id: "rt-other-device",
          userId: "user-1",
          clientId: "client-1",
          oauthSessionId: "sid-other",
          deviceName: "Test Device",
          deviceInfo: "TestAgent",
          userAgent: "TestAgent",
          createdAt: new Date(),
          revokedAt: null,
        },
      ]);
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
        callback(prisma as unknown as never)
      );

      await saveRefreshToken(
        "user-1",
        "token-new",
        new Date(Date.now() + 3600_000),
        { deviceName: "Test Device", userAgent: "TestAgent" },
        "client-1",
        "sid-new"
      );

      expect(mock.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ oauthSessionId: "sid-new" }),
      });
      expect(mock.update).not.toHaveBeenCalled();
    });
  });

  describe("extractDeviceInfo", () => {
    it("应提取设备和 IP 信息", () => {
      process.env.TRUST_PROXY = "true";
      const request = createMockRequest({
        "x-forwarded-for": "1.2.3.4",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      });

      const info = extractDeviceInfo(request);
      expect(info.ipAddress).toBe("1.2.3.4");
      expect(info.deviceName).toBe("Windows 浏览器");
      expect(info.userAgent).toContain("Windows");
    });
  });

  describe("atomicallyRotateRefreshToken 重用检测", () => {
    it("concurrent_rotation 应吊销该用户该 client 的整个 token 家族并记录审计", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockUser = await getMockUser();
      const { recordSsoEvent } = await import("@/lib/sso-audit");

      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-1",
        userId: "user-1",
        clientId: "client-1",
        revokedAt: null,
      });
      mockUser.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
      mockRt.updateMany
        // 乐观锁撤销返回 0 → 另一请求已先撤销，重读 revokedAt 判定良性/攻击
        .mockResolvedValueOnce({ count: 0 })
        // token 家族吊销
        .mockResolvedValueOnce({ count: 3 });
      // 重读旧 token：撤销时间超出 10 秒良性窗口 → 判定为并发重用攻击
      mockRt.findUnique.mockResolvedValueOnce({ revokedAt: new Date(Date.now() - 60_000) });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(result).toEqual({
        valid: false,
        reason: "concurrent_rotation",
        familyRevokedCount: 3,
      });

      // RFC 6819 §5.2.2.3：吊销该用户该 client 下全部活跃 refresh token
      expect(mockRt.updateMany).toHaveBeenNthCalledWith(2, {
        where: { userId: "user-1", clientId: "client-1", revokedAt: null },
        data: { revokedAt: expect.any(Date), revokedReason: "reuse" },
      });

      // 不应继续签发新 token
      expect(mockRt.create).not.toHaveBeenCalled();

      // 记录合规敏感审计事件
      expect(recordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          clientId: "client-1",
          success: false,
          detail: expect.objectContaining({
            action: "refresh_token_family_revoked",
            reason: "concurrent_rotation",
            familyRevokedCount: 3,
          }),
        })
      );
    });

    it("revoked（顺序重用已撤销 token）应吊销整个 token 家族、撤销 OAuthSession 并记录审计", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockSession = await getMockOAuthSession();
      const { recordSsoEvent } = await import("@/lib/sso-audit");

      // token 存在但已被撤销且超出 10 秒良性窗口 → 顺序重用攻击
      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-1",
        userId: "user-1",
        clientId: "client-1",
        revokedAt: new Date(Date.now() - 60_000),
      });
      mockRt.updateMany.mockResolvedValueOnce({ count: 2 });
      mockSession.updateMany.mockResolvedValueOnce({ count: 1 });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(result).toEqual({
        valid: false,
        reason: "revoked",
        familyRevokedCount: 2,
      });

      // RFC 6819 §5.2.2.3：吊销该用户该 client 下全部活跃 refresh token
      expect(mockRt.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revokedAt: null },
        data: { revokedAt: expect.any(Date), revokedReason: "reuse" },
      });

      // 同步撤销对应 OAuthSession（携带 sid 的 access token 即时失效）
      expect(mockSession.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });

      // 不应继续签发新 token
      expect(mockRt.create).not.toHaveBeenCalled();

      // 记录合规敏感审计事件
      expect(recordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          clientId: "client-1",
          success: false,
          detail: expect.objectContaining({
            action: "refresh_token_family_revoked",
            reason: "revoked",
            familyRevokedCount: 2,
          }),
        })
      );
    });

    it("device_limit（设备数超限被淘汰）应返回专属原因且不吊销家族", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();

      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-evicted",
        userId: "user-1",
        clientId: null,
        revokedAt: new Date(Date.now() - 60_000),
        revokedReason: "device_limit",
      });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      );

      expect(result).toEqual({
        valid: false,
        reason: "device_limit",
        familyRevokedCount: 0,
      });
      // 非泄漏信号：不吊销家族、不签发新 token
      expect(mockRt.updateMany).not.toHaveBeenCalled();
      expect(mockRt.create).not.toHaveBeenCalled();
    });

    it("force_logout/credential_change/logout 等非泄漏撤销：重放仅拒绝，不吊销家族", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      for (const revokedReason of [
        "force_logout",
        "credential_change",
        "logout",
        "admin_revoke",
        "user_revoke",
      ]) {
        mockRt.findFirst.mockResolvedValueOnce({
          id: "rt-revoked",
          userId: "user-1",
          clientId: null,
          revokedAt: new Date(Date.now() - 60_000), // 远超 3 秒良性窗口
          revokedReason,
        });

        const result = await atomicallyRotateRefreshToken(
          "user-1",
          "old-token",
          "new-token",
          new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        );

        // 非泄漏：专属 reason、不吊销家族；若旧实现会误判顺序重用吊销全部内部 token
        expect(result).toEqual({
          valid: false,
          reason: "session_revoked",
          familyRevokedCount: 0,
        });
      }

      expect(mockRt.updateMany).not.toHaveBeenCalled();
      expect(mockRt.create).not.toHaveBeenCalled();
    });

    it("revokeRefreshToken 按传入原因写入 revokedReason", async () => {
      const mockRt = await getMockRefreshToken();
      mockRt.updateMany.mockResolvedValueOnce({ count: 1 });

      const count = await revokeRefreshToken("user-1", undefined, null, "logout");

      expect(count).toBe(1);
      expect(mockRt.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", revokedAt: null, clientId: null },
        data: { revokedAt: expect.any(Date), revokedReason: "logout" },
      });
    });

    it("revokeOAuthRefreshTokensForUser 未指定 clientId 时只撤销 OAuth token", async () => {
      const mockRt = await getMockRefreshToken();
      mockRt.updateMany.mockResolvedValueOnce({ count: 2 });

      const count = await revokeOAuthRefreshTokensForUser("user-1");

      expect(count).toBe(2);
      expect(mockRt.updateMany).toHaveBeenCalledWith({
        where: {
          userId: "user-1",
          revokedAt: null,
          clientId: { not: null },
        },
        data: { revokedAt: expect.any(Date), revokedReason: "admin_revoke" },
      });
    });

    it("revokeOAuthRefreshTokensForUser 指定 clientId 时只撤销该 client", async () => {
      const mockRt = await getMockRefreshToken();
      mockRt.updateMany.mockResolvedValueOnce({ count: 1 });

      const count = await revokeOAuthRefreshTokensForUser("user-1", "client-abc", "admin_revoke");

      expect(count).toBe(1);
      expect(mockRt.updateMany).toHaveBeenCalledWith({
        where: {
          userId: "user-1",
          revokedAt: null,
          clientId: "client-abc",
        },
        data: { revokedAt: expect.any(Date), revokedReason: "admin_revoke" },
      });
    });

    it("missing（token 不存在/已过期）应吊销整个 token 家族、撤销 OAuthSession 并记录审计", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockSession = await getMockOAuthSession();
      const { recordSsoEvent } = await import("@/lib/sso-audit");

      mockRt.findFirst.mockResolvedValueOnce(null);
      mockRt.updateMany.mockResolvedValueOnce({ count: 1 });
      mockSession.updateMany.mockResolvedValueOnce({ count: 0 });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(result).toEqual({
        valid: false,
        reason: "missing",
        familyRevokedCount: 1,
      });

      expect(mockRt.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revokedAt: null },
        data: { revokedAt: expect.any(Date), revokedReason: "reuse" },
      });
      expect(mockSession.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(mockRt.create).not.toHaveBeenCalled();
      expect(recordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          clientId: "client-1",
          success: false,
          detail: expect.objectContaining({
            action: "refresh_token_family_revoked",
            reason: "missing",
          }),
        })
      );
    });

    it("重用检测的家族吊销是幂等的：重复触发不报错", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockSession = await getMockOAuthSession();

      mockRt.findFirst.mockResolvedValue({
        id: "rt-1",
        userId: "user-1",
        clientId: "client-1",
        revokedAt: new Date(Date.now() - 60_000),
      });
      // 第二次触发时家族已无活跃 token（updateMany count=0），不应抛错
      mockRt.updateMany.mockResolvedValue({ count: 0 });
      mockSession.updateMany.mockResolvedValue({ count: 0 });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const first = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );
      const second = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(first.valid).toBe(false);
      expect(second).toEqual({ valid: false, reason: "revoked", familyRevokedCount: 0 });
    });

    it("良性并发（撤销后 ≤10 秒内重发）应仅拒绝本次请求、不吊销家族、不记审计", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const { recordSsoEvent } = await import("@/lib/sso-audit");

      // 刚被另一请求轮换（revokedAt 在 10 秒内）：多 Tab / 拦截器重发的良性场景
      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-1",
        userId: "user-1",
        clientId: "client-1",
        revokedAt: new Date(),
      });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(result).toEqual({
        valid: false,
        reason: "concurrent_rotation",
        familyRevokedCount: 0,
      });

      // 不吊销家族（不误伤同一用户其他设备）、不签发新 token
      expect(mockRt.updateMany).not.toHaveBeenCalled();
      expect(mockRt.create).not.toHaveBeenCalled();
      // 未产生家族吊销 → 不记录审计噪音
      expect(recordSsoEvent).not.toHaveBeenCalled();
    });

    it("乐观锁竞态分支：重读 revokedAt ≤10 秒视为良性并发，不吊销家族", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockUser = await getMockUser();
      const { recordSsoEvent } = await import("@/lib/sso-audit");

      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-1",
        userId: "user-1",
        clientId: "client-1",
        revokedAt: null,
      });
      mockUser.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
      // 乐观锁撤销返回 0：另一请求刚先撤销
      mockRt.updateMany.mockResolvedValueOnce({ count: 0 });
      // 重读：撤销时间在 10 秒良性窗口内
      mockRt.findUnique.mockResolvedValueOnce({ revokedAt: new Date() });
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
        return callback(prisma as unknown as never);
      });

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        undefined,
        "client-1"
      );

      expect(result).toEqual({
        valid: false,
        reason: "concurrent_rotation",
        familyRevokedCount: 0,
      });

      // 仅第一次乐观锁撤销，无家族吊销、无新 token、无审计
      expect(mockRt.updateMany).toHaveBeenCalledTimes(1);
      expect(mockRt.create).not.toHaveBeenCalled();
      expect(recordSsoEvent).not.toHaveBeenCalled();
    });

    it("相同 UA 的 OAuth 会话独立轮换，不覆盖其他 sid", async () => {
      const { prisma } = await import("../prisma");
      const mockRt = await getMockRefreshToken();
      const mockUser = await getMockUser();
      const mockSession = await getMockOAuthSession();
      mockRt.findFirst.mockResolvedValueOnce({
        id: "rt-old",
        userId: "user-1",
        clientId: "client-1",
        oauthSessionId: "sid-current",
        revokedAt: null,
      });
      mockUser.findUnique.mockResolvedValueOnce({ status: "ACTIVE" });
      mockRt.updateMany.mockResolvedValueOnce({ count: 1 });
      mockRt.findMany.mockResolvedValueOnce([
        {
          id: "rt-other-device",
          userId: "user-1",
          clientId: "client-1",
          oauthSessionId: "sid-other",
          revokedAt: null,
        },
      ]);
      vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
        callback(prisma as unknown as never)
      );

      const result = await atomicallyRotateRefreshToken(
        "user-1",
        "old-token",
        "new-token",
        new Date(Date.now() + 3600_000),
        undefined,
        "client-1",
        "sid-current"
      );

      expect(result.valid).toBe(true);
      expect(mockRt.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ oauthSessionId: "sid-current" }),
      });
      expect(mockRt.update).not.toHaveBeenCalled();
      expect(mockSession.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("cleanupRevokedSessionsAndTokens", () => {
    it("应物理删除撤销超过 30 天或过期超过 30 天的会话、撤销超过 30 天的 Token", async () => {
      const mockSession = await getMockOAuthSession();
      const mockRt = await getMockRefreshToken();
      mockSession.deleteMany.mockResolvedValue({ count: 2 });
      mockRt.deleteMany.mockResolvedValue({ count: 5 });

      const result = await cleanupRevokedSessionsAndTokens();

      expect(result).toEqual({ sessions: 2, tokens: 5 });
      // 过期但未撤销的会话也需被清理（OR 条件），阈值均为 30 天前
      expect(mockSession.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [{ revokedAt: { lt: expect.any(Date) } }, { expiresAt: { lt: expect.any(Date) } }],
        },
      });
      expect(mockRt.deleteMany).toHaveBeenCalledWith({
        where: { revokedAt: { lt: expect.any(Date) } },
      });
    });

    it("清理失败应抛出异常（由 cron 运行记录标记失败，避免假成功）", async () => {
      const mockSession = await getMockOAuthSession();
      mockSession.deleteMany.mockRejectedValue(new Error("db down"));

      await expect(cleanupRevokedSessionsAndTokens()).rejects.toThrow("db down");
    });
  });

  describe("cleanupRevokedUserConsents", () => {
    it("应物理删除撤销超过 30 天的用户授权记录", async () => {
      const mockConsent = await getMockUserConsent();
      mockConsent.deleteMany.mockResolvedValue({ count: 4 });

      const result = await cleanupRevokedUserConsents();

      expect(result).toBe(4);
      expect(mockConsent.deleteMany).toHaveBeenCalledWith({
        where: { revokedAt: { lt: expect.any(Date) } },
      });
    });

    it("清理失败应抛出异常", async () => {
      const mockConsent = await getMockUserConsent();
      mockConsent.deleteMany.mockRejectedValue(new Error("db down"));

      await expect(cleanupRevokedUserConsents()).rejects.toThrow("db down");
    });
  });
});
