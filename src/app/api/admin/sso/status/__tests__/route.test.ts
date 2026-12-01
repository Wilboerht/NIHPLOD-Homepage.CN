import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { BODY_LIMITS } from "@/lib/body-limits";

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { admin: { findMany: vi.fn() } } }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/logger", () => ({ apiConsole: { error: vi.fn() } }));

import { POST } from "@/app/api/admin/sso/status/route";

describe("POST /api/admin/sso/status body limits", () => {
  it("认证前拒绝超过流式读取上限的请求", async () => {
    const request = new NextRequest("http://localhost/api/admin/sso/status", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(BODY_LIMITS.authJson + 1),
      },
      body: "{}",
    });

    const response = await POST(request);

    expect(response.status).toBe(413);
  });
});
