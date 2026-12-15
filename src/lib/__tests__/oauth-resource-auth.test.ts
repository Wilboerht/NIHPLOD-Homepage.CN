import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockVerifyOAuthAccessToken = vi.fn();
const mockIsTokenBlacklisted = vi.fn();
const mockValidateDPoPProof = vi.fn();

vi.mock("@/lib/jwt", () => ({
  verifyOAuthAccessToken: (...args: unknown[]) => mockVerifyOAuthAccessToken(...args),
}));
vi.mock("@/lib/token-blacklist", () => ({
  isTokenBlacklisted: (...args: unknown[]) => mockIsTokenBlacklisted(...args),
}));
vi.mock("@/lib/oauth-cors", () => ({
  getOAuthCorsHeaders: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));
vi.mock("@/lib/sso-audit", () => ({ scheduleSsoEvent: vi.fn() }));
vi.mock("@/lib/dpop", () => ({
  validateDPoPProof: (...args: unknown[]) => mockValidateDPoPProof(...args),
  computeDPoPAth: vi.fn().mockReturnValue("ath"),
  dpopNonceHeader: vi.fn((nonce: string) => ({ "DPoP-Nonce": nonce })),
  getDPoPHtu: vi.fn().mockReturnValue("https://nihplod.cn/api/oauth/userinfo"),
}));
vi.mock("@/lib/oauth-constants", () => ({
  getIssuer: vi.fn().mockReturnValue("https://nihplod.cn"),
}));
vi.mock("@/lib/consent-status", () => ({
  getConsentStatus: vi.fn().mockResolvedValue({
    required: false,
    missing: [],
    versions: { privacy: "2026-11-19", terms: "2026-11-19" },
  }),
}));

import { authenticateOAuthResourceRequest } from "@/lib/oauth-resource-auth";

function request(scheme: "Bearer" | "DPoP", withProof = false) {
  return new NextRequest("https://nihplod.cn/api/oauth/userinfo", {
    headers: {
      Authorization: `${scheme} token-value`,
      ...(withProof ? { DPoP: "proof-value" } : {}),
    },
  });
}

describe("OAuth resource authorization schemes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTokenBlacklisted.mockResolvedValue(null);
    mockValidateDPoPProof.mockResolvedValue({ valid: true, jkt: "key-thumbprint" });
  });

  it("普通 token 使用 Bearer scheme", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({ id: "user-1", client_id: "client-1" });
    const result = await authenticateOAuthResourceRequest(request("Bearer"), "GET");
    expect(result.ok).toBe(true);
  });

  it("DPoP 绑定 token 接受标准 DPoP scheme 并验证 proof", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "client-1",
      cnf: { jkt: "key-thumbprint" },
    });
    const result = await authenticateOAuthResourceRequest(request("DPoP", true), "GET");
    expect(result.ok).toBe(true);
    expect(mockValidateDPoPProof).toHaveBeenCalledOnce();
  });

  it("DPoP 绑定 token 拒绝 Bearer scheme", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({
      id: "user-1",
      client_id: "client-1",
      cnf: { jkt: "key-thumbprint" },
    });
    const result = await authenticateOAuthResourceRequest(request("Bearer", true), "GET");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get("www-authenticate")).toMatch(/^DPoP /);
    }
    expect(mockValidateDPoPProof).not.toHaveBeenCalled();
  });

  it("未绑定 token 不允许伪装成 DPoP token", async () => {
    mockVerifyOAuthAccessToken.mockResolvedValue({ id: "user-1", client_id: "client-1" });
    const result = await authenticateOAuthResourceRequest(request("DPoP", true), "GET");
    expect(result.ok).toBe(false);
    expect(mockValidateDPoPProof).not.toHaveBeenCalled();
  });
});
