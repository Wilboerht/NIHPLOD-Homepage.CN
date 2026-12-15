import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { verifyAuthMock, rateLimitMock, csrfMock, logMock } = vi.hoisted(() => ({
  verifyAuthMock: vi.fn(),
  rateLimitMock: vi.fn(),
  csrfMock: vi.fn(),
  logMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuthMock(...args),
  checkAdminRateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: (...args: unknown[]) => csrfMock(...args),
  csrfForbiddenResponse: () =>
    Response.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));
vi.mock("@/lib/logger", () => ({
  apiLogger: { error: (...args: unknown[]) => logMock(...args), info: vi.fn(), warn: vi.fn() },
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { POST } from "../route";

const ADMIN = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/client-errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const payload = {
  name: "TypeError",
  message: "Cannot read properties of undefined",
  route: "/admin/messages",
  source: "error-boundary",
};

describe("POST /api/admin/client-errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthMock.mockResolvedValue(ADMIN);
    rateLimitMock.mockResolvedValue(null);
    csrfMock.mockReturnValue(true);
  });

  it("CSRF 失败返回 403", async () => {
    csrfMock.mockReturnValue(false);
    const res = await POST(createRequest(payload));
    expect(res.status).toBe(403);
  });

  it("未登录返回 401", async () => {
    verifyAuthMock.mockResolvedValue(null);
    const res = await POST(createRequest(payload));
    expect(res.status).toBe(401);
  });

  it("参数非法返回 400", async () => {
    const res = await POST(createRequest({ name: "", message: "" }));
    expect(res.status).toBe(400);
  });

  it("记录脱敏后的客户端异常并返回 200", async () => {
    const res = await POST(
      createRequest({
        ...payload,
        message: "用户 13800138000 / test@example.com 渲染失败",
        stack: "TypeError: boom\n    at Component (/admin/messages)",
      })
    );

    expect(res.status).toBe(200);
    expect(logMock).toHaveBeenCalledWith(
      "管理端客户端异常",
      expect.objectContaining({
        adminId: "admin-1",
        route: "/admin/messages",
        errorMessage: "用户 [PHONE] / [EMAIL] 渲染失败",
      })
    );
  });
});
