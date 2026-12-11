import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { sendMock, auditMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  auditMock: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn(),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: auditMock,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/wecom", () => ({
  isWecomTargetConfigured: () => true,
  sendWecomNotificationToTarget: sendMock,
  WECOM_TARGET_IDS: ["main", "ops", "jobs", "alerts"],
  WECOM_TARGET_LABELS: {
    main: "综合管理群",
    ops: "运营群",
    jobs: "招聘群",
    alerts: "技术告警群",
  },
}));

import { verifyAuth } from "@/lib/auth";
import { POST } from "../route";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const OPS = { id: "admin-2", email: "ops@test.com", name: "Ops", role: "ops" };

function request(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/notification-routing/test", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  } as never);
}

describe("notification routing test API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    sendMock.mockResolvedValue({ success: true });
    auditMock.mockResolvedValue(true);
  });

  it("测试发送并写审计", async () => {
    const response = await POST(request({ target: "ops" }));
    expect(response.status).toBe(200);
    expect(sendMock).toHaveBeenCalledWith(expect.stringContaining("通知路由测试"), "ops");
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "wecom_route_test", targetId: "ops" })
    );
  });

  it("发送失败返回 502", async () => {
    sendMock.mockResolvedValue({ success: false, error: "bad gateway" });
    const response = await POST(request({ target: "main" }));
    expect(response.status).toBe(502);
  });

  it("非 owner 测试综合管理群返回 403", async () => {
    vi.mocked(verifyAuth).mockResolvedValue(OPS as never);
    const response = await POST(request({ target: "main" }));
    expect(response.status).toBe(403);
    expect(sendMock).not.toHaveBeenCalled();
  });
});
