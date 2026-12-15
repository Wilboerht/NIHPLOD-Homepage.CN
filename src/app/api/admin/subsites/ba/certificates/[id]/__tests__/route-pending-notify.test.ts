import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  mockVerifyAuth,
  mockCheckAdminRateLimit,
  mockValidateCSRFToken,
  mockBaCertificateRequest,
  mockCreateAuditLog,
  mockNotifyBaCertificatePendingReview,
} = vi.hoisted(() => ({
  mockVerifyAuth: vi.fn(),
  mockCheckAdminRateLimit: vi.fn(),
  mockValidateCSRFToken: vi.fn(),
  mockBaCertificateRequest: vi.fn(),
  mockCreateAuditLog: vi.fn(),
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

vi.mock("@/lib/ba-certificate-proxy", () => ({
  baCertificateRequest: (...args: unknown[]) => mockBaCertificateRequest(...args),
}));

vi.mock("@/lib/audit", () => ({
  createAuditLog: (...args: unknown[]) => mockCreateAuditLog(...args),
  beginAuditLog: async (...args: unknown[]) => { await mockCreateAuditLog(...args); return "audit-1"; },
  finishAuditLog: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/ba-certificate-notify", () => ({
  notifyBaCertificatePendingReview: (...args: unknown[]) =>
    mockNotifyBaCertificatePendingReview(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { PATCH } from "../route";

const UPDATE_ADMIN = {
  id: "admin-update",
  email: "update@test.com",
  name: "Update",
  role: "ops",
  permissionOverrides: ["ba:certificates:update"],
};
const READ_ONLY_ADMIN = {
  id: "admin-read",
  email: "read@test.com",
  name: "Read",
  role: "ops",
  permissionOverrides: ["ba:certificates:read"],
};

const params = { params: Promise.resolve({ id: "cert-1" }) };

const draft = {
  companyName: "测试公司",
  shopName: "测试店铺",
  scopeText: "予以下渠道：\n淘宝\n说明",
  startDate: "2026-01-01",
  endDate: "2026-12-31",
};

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/subsites/ba/certificates/cert-1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

describe("PATCH /api/admin/subsites/ba/certificates/[id] 待审核通知", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAuth.mockResolvedValue(UPDATE_ADMIN);
    mockCheckAdminRateLimit.mockResolvedValue(null);
    mockValidateCSRFToken.mockReturnValue(true);
    mockBaCertificateRequest.mockResolvedValue({
      ok: true,
      status: 200,
      data: { id: "cert-1", certNumber: "BAVP-1", displayStatus: "PENDING" },
    });
    mockCreateAuditLog.mockResolvedValue(undefined);
  });

  it("编辑待审证书后发送待审核通知", async () => {
    const res = await PATCH(createRequest({ draft, idempotencyKey: "key-1" }), params);

    expect(res.status).toBe(200);
    expect(mockNotifyBaCertificatePendingReview).toHaveBeenCalledWith(
      expect.objectContaining({ certNumber: "BAVP-1", displayStatus: "PENDING" }),
      "key-1",
      UPDATE_ADMIN.name
    );
  });

  it("返回状态非 PENDING 时不发送待审核通知", async () => {
    mockBaCertificateRequest.mockResolvedValue({
      ok: true,
      status: 200,
      data: { id: "cert-1", certNumber: "BAVP-1", displayStatus: "REJECTED" },
    });

    const res = await PATCH(createRequest({ draft, idempotencyKey: "key-1" }), params);

    expect(res.status).toBe(200);
    expect(mockNotifyBaCertificatePendingReview).not.toHaveBeenCalled();
  });

  it("无修改权限时返回 403 且不调用 BA", async () => {
    mockVerifyAuth.mockResolvedValue(READ_ONLY_ADMIN);

    const res = await PATCH(createRequest({ draft, idempotencyKey: "key-1" }), params);

    expect(res.status).toBe(403);
    expect(mockBaCertificateRequest).not.toHaveBeenCalled();
    expect(mockNotifyBaCertificatePendingReview).not.toHaveBeenCalled();
  });
});
