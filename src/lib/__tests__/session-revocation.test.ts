import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdateMany = vi.fn();
const mockVerifyRefreshToken = vi.fn();
const mockSignUserToken = vi.fn();
const mockSignRefreshToken = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    refreshToken: { updateMany: (...args: unknown[]) => mockUpdateMany(...args) },
    oAuthSession: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/jwt", () => ({
  verifyRefreshToken: (...args: unknown[]) => mockVerifyRefreshToken(...args),
  signUserToken: (...args: unknown[]) => mockSignUserToken(...args),
  signRefreshToken: (...args: unknown[]) => mockSignRefreshToken(...args),
}));
vi.mock("@/lib/auth-security", () => ({
  hashRefreshToken: vi.fn((token: string) => `hash:${token}`),
}));
vi.mock("@/lib/backchannel-logout", () => ({
  enqueueBackchannelLogoutForActiveSessions: vi.fn(),
  scheduleBackchannelRedelivery: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ apiConsole: { warn: vi.fn() } }));

import { reissueCurrentSessionAfterCredentialChange } from "@/lib/session-revocation";

describe("reissueCurrentSessionAfterCredentialChange", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyRefreshToken.mockResolvedValue({ id: "user-1", iat: 100, auth_time: 90 });
    mockSignUserToken.mockResolvedValue("new-access");
    mockSignRefreshToken.mockResolvedValue("new-refresh");
    mockUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("为保留的当前设备原子替换 refresh token 并保留 auth_time", async () => {
    const result = await reissueCurrentSessionAfterCredentialChange("user-1", "old-refresh");

    expect(result).toEqual({ accessToken: "new-access", refreshToken: "new-refresh" });
    expect(mockSignUserToken).toHaveBeenCalledWith({ id: "user-1", authTime: 90 });
    expect(mockSignRefreshToken).toHaveBeenCalledWith({ id: "user-1", authTime: 90 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user-1",
          clientId: null,
          token: "hash:old-refresh",
          revokedAt: null,
        }),
        data: expect.objectContaining({ token: "hash:new-refresh", revokedReason: null }),
      })
    );
  });

  it("OAuth refresh token 不得用于换发主站会话", async () => {
    mockVerifyRefreshToken.mockResolvedValue({ id: "user-1", client_id: "client-1" });
    expect(await reissueCurrentSessionAfterCredentialChange("user-1", "oauth-token")).toBeNull();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("数据库未匹配当前设备时不下发新会话", async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 });
    expect(await reissueCurrentSessionAfterCredentialChange("user-1", "old-refresh")).toBeNull();
  });
});
