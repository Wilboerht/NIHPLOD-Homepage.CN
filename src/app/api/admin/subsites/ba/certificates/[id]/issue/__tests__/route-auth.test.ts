/**
 * POST /api/admin/subsites/ba/certificates/[id]/issue 鉴权测试
 *
 * 覆盖待审证书「核发」：
 * - 必须拥有 ba:certificates:issue
 * - 必须通过 step-up
 * - 鉴权失败时不会代理到 BA 内部接口
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  mockVerifyAuth,
  mockCheckAdminRateLimit,
  mockValidateCSRFToken,
  mockRequireAdminStepUp,
  mockBaCertificateRequest,
  mockCreateAuditLog,
  mockNotifyBaCertificateIssued,
} = vi.hoisted(() => ({
  mockVerifyAuth: vi.fn(),
  mockCheckAdminRateLimit: vi.fn(),
  mockValidateCSRFToken: vi.fn(),
  mockRequireAdminStepUp: vi.fn(),
  mockBaCertificateRequest: vi.fn(),
  mockCreateAuditLog: vi.fn(),
  mockNotifyBaCertificateIssued: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => mockVerifyAuth(...args),
  checkAdminRateLimit: (...args: unknown[]) => mockCheckAdminRateLimit(...args),
}));

vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: (...args: unknown[]) => mockValidateCSRFToken(...args),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));

vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: (...args: unknown[]) => mockRequireAdminStepUp(...args),
}));

vi.mock("@/lib/ba-certificate-proxy", () => ({
  baCertificateRequest: (...args: unknown[]) => mockBaCertificateRequest(...args),
}));

vi.mock("@/lib/audit", () => ({
  createAuditLog: (...args: unknown[]) => mockCreateAuditLog(...args),
  beginAuditLog: async (...args: unknown[]) => { await mockCreateAuditLog(...args); return "audit-1"; },
  finishAuditLog: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/ba-certificate-notify", () => ({
  notifyBaCertificateIssued: (...args: unknown[]) => mockNotifyBaCertificateIssued(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

const ISSUE_ADMIN = {
  id: "admin-issue",
  email: "issue@test.com",
  name: "Issue",
  role: "ops",
  permissionOverrides: ["ba:certificates:issue"],
};
const READ_ONLY_ADMIN = {
  id: "admin-read",
  email: "read@test.com",
  name: "Read",
  role: "ops",
  permissionOverrides: ["ba:certificates:read"],
};

const draft = {
  companyName: "测试公司",
  shopName: "测试店铺",
  scopeText: "予以下渠道：\n淘宝\n说明",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
};

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/subsites/ba/certificates/cert-1/issue", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

const context = { params: Promise.resolve({ id: "cert-1" }) };

describe("POST /api/admin/subsites/ba/certificates/[id]/issue 鉴权", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue(ISSUE_ADMIN);
    mockCheckAdminRateLimit.mockResolvedValue(null);
    mockValidateCSRFToken.mockReturnValue(true);
    mockRequireAdminStepUp.mockResolvedValue(null);
    mockBaCertificateRequest.mockResolvedValue({
      ok: true,
      status: 200,
      data: { id: "cert-1", certNumber: "BAVP-1" },
    });
    mockCreateAuditLog.mockResolvedValue(undefined);
  });

  it("未登录返回 401 且不调用 BA", async () => {
    mockVerifyAuth.mockResolvedValue(null);
    const res = await POST(createRequest({ draft }), context);

    expect(res.status).toBe(401);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("只有查看权限时不能核发", async () => {
    mockVerifyAuth.mockResolvedValue(READ_ONLY_ADMIN);
    const res = await POST(createRequest({ draft }), context);

    expect(res.status).toBe(403);
    expect(mockRequireAdminStepUp).not.toHaveBeenCalled();
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("未通过 step-up 时不会调用 BA", async () => {
    mockRequireAdminStepUp.mockResolvedValue(
      NextResponse.json(
        { success: false, error: { code: "TOTP_REQUIRED", message: "请输入二次验证码" } },
        { status: 400 }
      )
    );

    const res = await POST(createRequest({ draft }), context);

    expect(res.status).toBe(400);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("核发通过后将草稿转发给 BA 并写审计", async () => {
    const res = await POST(createRequest({ draft, idempotencyKey: "key-1" }), context);

    expect(res.status).toBe(200);
    expect(mockRequireAdminStepUp).toHaveBeenCalled();
    expect(mockBaCertificateRequest).toHaveBeenCalledWith(
      ISSUE_ADMIN,
      "/api/internal/admin/certificates/cert-1/issue",
      expect.objectContaining({
        method: "POST",
        idempotencyKey: "key-1",
        body: expect.objectContaining({ draft }),
      })
    );
    expect(mockCreateAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "ba_certificate_issue", targetId: "cert-1" })
    );
    expect(mockNotifyBaCertificateIssued).toHaveBeenCalledWith(
      expect.objectContaining({ certNumber: "BAVP-1" }),
      "key-1"
    );
  });
});
