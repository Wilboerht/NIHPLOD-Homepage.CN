import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { authMock, renderMock, findMessageMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  renderMock: vi.fn(),
  findMessageMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: authMock,
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({ hasAdminPermission: () => true }));
vi.mock("@/lib/validation", () => ({
  validateCUID: () => true,
  invalidIdResponse: () => new Response(null, { status: 400 }),
}));
vi.mock("@/lib/email/access", () => ({ canAccessEmailAccount: () => true }));
vi.mock("@/lib/email/message-render", () => ({
  renderEmailMessageDocument: renderMock,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { emailMessage: { findUnique: findMessageMock } },
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/email/read-audit", () => ({
  auditEmailRead: vi.fn().mockResolvedValue(undefined),
}));

import { GET } from "../route";

describe("email frame route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ id: "admin-1", role: "owner" });
    findMessageMock.mockResolvedValue({
      htmlBody: '<img src="cid:logo@x">',
      textBody: null,
      account: { allowedRoles: ["admin"] },
      attachments: [
        {
          id: "att-1",
          filename: "logo.png",
          contentType: "image/png",
          sizeBytes: 10,
          contentId: "logo@x",
          storageKey: "private-local:logo.png",
          scanStatus: "SKIPPED",
        },
      ],
    });
    renderMock.mockResolvedValue("<html><body>ok</body></html>");
  });

  it("使用严格 CSP 渲染 frame，远程图片由同源代理处理", async () => {
    const request = new NextRequest(
      "https://nihplod.cn/api/admin/email/messages/msg-1/frame?images=1"
    );
    const response = await GET(request, { params: Promise.resolve({ id: "msg-1" }) });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toContain("img-src 'self' data:");
    expect(response.headers.get("content-security-policy")).not.toContain("http:");
    expect(renderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        allowRemoteImages: true,
        baseUrl: "/",
      })
    );
  });
});
