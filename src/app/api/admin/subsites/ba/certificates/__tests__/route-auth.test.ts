/**
 * POST /api/admin/subsites/ba/certificates 鉴权测试
 *
 * 覆盖「提报证书」(mode=submit) 与「直接核发」(mode=issue)：
 * - 权限点必须与 mode 匹配（submit / issue 不可互相越权）
 * - 直接核发必须通过 step-up，提报不需要
 * - CSRF 失败时拒绝请求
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
  mockNotifyBaCertificatePendingReview,
} = vi.hoisted(() => ({
  mockVerifyAuth: vi.fn(),
  mockCheckAdminRateLimit: vi.fn(),
  mockValidateCSRFToken: vi.fn(),
  mockRequireAdminStepUp: vi.fn(),
  mockBaCertificateRequest: vi.fn(),
  mockCreateAuditLog: vi.fn(),
  mockNotifyBaCertificateIssued: vi.fn(),
  mockNotifyBaCertificatePendingReview: vi.fn(),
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
  notifyBaCertificatePendingReview: (...args: unknown[]) =>
    mockNotifyBaCertificatePendingReview(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

const SUBMIT_ONLY = {
  id: "admin-submit",
  email: "submit@test.com",
  name: "Submit",
  role: "ops",
  permissionOverrides: ["ba:certificates:submit"],
};
const ISSUE_ONLY = {
  id: "admin-issue",
  email: "issue@test.com",
  name: "Issue",
  role: "ops",
  permissionOverrides: ["ba:certificates:issue"],
};

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/subsites/ba/certificates", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

const draft = {
  companyName: "测试公司",
  shopName: "测试店铺",
  scopeText: "予以下渠道：\n淘宝\n说明",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
};

describe("POST /api/admin/subsites/ba/certificates 鉴权", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue(SUBMIT_ONLY);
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
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(401);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("CSRF 校验失败返回 403 且不调用 BA", async () => {
    mockValidateCSRFToken.mockReturnValue(false);
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(403);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("仅有提报权限时不能以 issue 模式越权核发", async () => {
    const res = await POST(createRequest({ mode: "issue", draft }));

    expect(res.status).toBe(403);
    expect(mockRequireAdminStepUp).not.toHaveBeenCalled();
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("仅有核发权限时不能以 submit 模式提报", async () => {
    mockVerifyAuth.mockResolvedValue(ISSUE_ONLY);
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(403);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("提报需要 submit 权限且不需要 step-up", async () => {
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(200);
    expect(mockRequireAdminStepUp).not.toHaveBeenCalled();
    expect(mockBaCertificateRequest).toHaveBeenCalledWith(
      SUBMIT_ONLY,
      "/api/internal/admin/certificates",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ mode: "submit", draft }),
      })
    );
  });

  it("直接核发需要 issue 权限与 step-up，未验证时不会调用 BA", async () => {
    mockVerifyAuth.mockResolvedValue(ISSUE_ONLY);
    mockRequireAdminStepUp.mockResolvedValue(
      NextResponse.json(
        { success: false, error: { code: "TOTP_REQUIRED", message: "请输入二次验证码" } },
        { status: 400 }
      )
    );

    const res = await POST(createRequest({ mode: "issue", draft }));

    expect(res.status).toBe(400);
    expect(mockRequireAdminStepUp).toHaveBeenCalled();
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
  });

  it("直接核发通过 step-up 后才代理到 BA", async () => {
    mockVerifyAuth.mockResolvedValue(ISSUE_ONLY);
    const res = await POST(createRequest({ mode: "issue", draft }));

    expect(res.status).toBe(200);
    expect(mockRequireAdminStepUp).toHaveBeenCalled();
    expect(mockBaCertificateRequest).toHaveBeenCalledWith(
      ISSUE_ONLY,
      "/api/internal/admin/certificates",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ mode: "issue", draft }),
      })
    );
    expect(mockNotifyBaCertificateIssued).toHaveBeenCalledWith(
      expect.objectContaining({ certNumber: "BAVP-1" }),
      expect.any(String)
    );
    expect(mockNotifyBaCertificatePendingReview).not.toHaveBeenCalled();
  });

  it("提报成功后发送待审核通知", async () => {
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(200);
    expect(mockNotifyBaCertificatePendingReview).toHaveBeenCalledWith(
      expect.objectContaining({ certNumber: "BAVP-1" }),
      expect.any(String),
      SUBMIT_ONLY.name
    );
  });

  it("提报模式不发送核发通知", async () => {
    const res = await POST(createRequest({ mode: "submit", draft }));

    expect(res.status).toBe(200);
    expect(mockNotifyBaCertificateIssued).not.toHaveBeenCalled();
  });
});
