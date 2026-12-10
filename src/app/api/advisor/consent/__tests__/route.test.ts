import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetConsent = vi.fn();
const mockRecordConsent = vi.fn();
const mockRevokeConsent = vi.fn();
const mockLoadMember = vi.fn();

vi.mock("@/lib/auth", () => ({
  withUserOrOAuthAuth:
    (handler: (request: NextRequest, user: { id: string }) => Promise<Response>) =>
    (request: NextRequest) =>
      handler(request, { id: "user-1" }),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/client-ip", () => ({
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn(),
}));
vi.mock("@/lib/advisor-consent", () => ({
  ADVISOR_AI_CONSENT_NOTICE: "当前 AI 处理说明",
  ADVISOR_AI_CONSENT_NOTICE_HASH: "notice-hash-current",
  ADVISOR_AI_CONSENT_VERSION: "2026-12-09",
  getAdvisorAiConsent: (...args: unknown[]) => mockGetConsent(...args),
  recordAdvisorAiConsent: (...args: unknown[]) => mockRecordConsent(...args),
  revokeAdvisorAiConsent: (...args: unknown[]) => mockRevokeConsent(...args),
}));
vi.mock("@/lib/advisor-support", () => ({
  advisorAuthOptions: () => ({}),
  hasAdvisorAccess: (level: string) => level !== "REGULAR",
  loadAdvisorMember: (...args: unknown[]) => mockLoadMember(...args),
}));

import { DELETE, GET, POST } from "@/app/api/advisor/consent/route";

function request(method: string, body?: unknown) {
  return new NextRequest("https://nihplod.cn/api/advisor/consent", {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("advisor AI consent route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadMember.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      membershipLevel: "SILVER",
      nickname: "n",
    });
    mockGetConsent.mockResolvedValue(null);
    mockRevokeConsent.mockResolvedValue(undefined);
    mockRecordConsent.mockResolvedValue({
      version: "2026-12-09",
      grantedAt: new Date("2026-12-10T00:00:00.000Z"),
    });
  });

  it("GET 返回当前说明版本、hash 与同意状态", async () => {
    const res = await GET(request("GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({
      required: true,
      granted: false,
      version: "2026-12-09",
      noticeHash: "notice-hash-current",
      notice: "当前 AI 处理说明",
    });
  });

  it("POST 版本不一致返回 409 且不落库", async () => {
    const res = await POST(request("POST", { version: "2026-12-01" }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_CONSENT_VERSION_CHANGED");
    expect(body.error.noticeHash).toBe("notice-hash-current");
    expect(mockRecordConsent).not.toHaveBeenCalled();
  });

  it("POST 说明内容 hash 不一致返回 409", async () => {
    const res = await POST(
      request("POST", { version: "2026-12-09", noticeHash: "stale-hash" })
    );
    expect(res.status).toBe(409);
    expect(mockRecordConsent).not.toHaveBeenCalled();
  });

  it("POST 版本与 hash 一致时记录同意", async () => {
    const res = await POST(
      request("POST", { version: "2026-12-09", noticeHash: "notice-hash-current" })
    );
    expect(res.status).toBe(200);
    expect(mockRecordConsent).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" })
    );
  });

  it("DELETE 撤回 AI 同意（不要求法律同意）", async () => {
    const res = await DELETE(request("DELETE"));
    expect(res.status).toBe(200);
    expect(mockRevokeConsent).toHaveBeenCalledWith("user-1");
  });
});
