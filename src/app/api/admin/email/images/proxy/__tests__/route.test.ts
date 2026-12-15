import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { authMock, fetchImageMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  fetchImageMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: authMock,
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({ hasAdminPermission: () => true }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/email/image-proxy", () => ({
  EMAIL_IMAGE_PROXY_PLACEHOLDER: Buffer.from("placeholder"),
  EmailImageProxyError: class EmailImageProxyError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  fetchRemoteEmailImage: fetchImageMock,
}));

import { GET } from "../route";

describe("email image proxy route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.mockResolvedValue({ id: "admin-1", role: "owner" });
    fetchImageMock.mockResolvedValue({
      body: Buffer.from("image-bytes"),
      contentType: "image/png",
    });
  });

  it("返回同源代理图片", async () => {
    const response = await GET(
      new NextRequest(
        `https://nihplod.cn/api/admin/email/images/proxy?url=${encodeURIComponent(
          "https://cdn.example.com/a.png"
        )}`
      )
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toContain("private");
    expect(await response.text()).toBe("image-bytes");
  });

  it("上游失败时返回占位图而不是裂图", async () => {
    fetchImageMock.mockRejectedValue(new Error("upstream down"));
    const response = await GET(
      new NextRequest(
        `https://nihplod.cn/api/admin/email/images/proxy?url=${encodeURIComponent(
          "https://cdn.example.com/upstream-down.png"
        )}`
      )
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
  });
});
