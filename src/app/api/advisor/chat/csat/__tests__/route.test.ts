import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  loadMember: vi.fn(),
  getConversation: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { supportCsat: { create: mocks.create } },
}));
vi.mock("@/generated/prisma/client", () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(code = "P2002") {
        super("known");
        this.code = code;
      }
    },
  },
}));
vi.mock("@/lib/auth", () => ({
  withUserOrOAuthAuth:
    (handler: (request: NextRequest, payload: { id: string }) => Promise<Response>) =>
    (request: NextRequest) =>
      handler(request, { id: "user-1" }),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/advisor-support", () => ({
  advisorAuthOptions: () => ({}),
  getOrCreateAdvisorConversation: (...args: unknown[]) => mocks.getConversation(...args),
  hasAdvisorAccess: () => true,
  loadAdvisorMember: (...args: unknown[]) => mocks.loadMember(...args),
  SUPPORT_STATUS: { CLOSED: "CLOSED", AI_ACTIVE: "AI_ACTIVE" },
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyOperationalEvent: (...args: unknown[]) => mocks.notify(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

function request(body: unknown) {
  return new NextRequest("https://nihplod.cn/api/advisor/chat/csat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/advisor/chat/csat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadMember.mockResolvedValue({
      id: "user-1",
      nickname: "测试",
      status: "ACTIVE",
      membershipLevel: "DIAMOND",
    });
    mocks.getConversation.mockResolvedValue({
      id: "c1",
      status: "CLOSED",
      lastClosedAt: new Date("2026-12-14T10:00:00Z"),
      lastClosedByAdminId: "admin-1",
    });
    mocks.create.mockResolvedValue({
      id: "csat-1",
      rating: 5,
      comment: "很好",
      createdAt: new Date("2026-12-14T10:05:00Z"),
    });
  });

  it("提交 CSAT 并记录归属客服", async () => {
    const response = await POST(request({ rating: 5, comment: "很好" }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.rating).toBe(5);
    expect(mocks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "c1",
        userId: "user-1",
        supportAdminId: "admin-1",
        rating: 5,
        cycleKey: "2026-12-14T10:00:00.000Z",
      }),
      select: expect.anything(),
    });
  });

  it("未关闭的会话不可评价", async () => {
    mocks.getConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      lastClosedAt: null,
      lastClosedByAdminId: null,
    });
    const response = await POST(request({ rating: 5 }));
    expect(response.status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("同一轮重复评价返回 409", async () => {
    const error = new Error("unique");
    (error as Error & { code: string }).code = "P2002";
    const { Prisma } = await import("@/generated/prisma/client");
    mocks.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("P2002", { clientVersion: "test" } as never)
    );
    const response = await POST(request({ rating: 4 }));
    expect(response.status).toBe(409);
  });
});
