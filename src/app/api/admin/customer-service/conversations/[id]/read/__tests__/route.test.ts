import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findConversation: vi.fn(),
  findMessage: vi.fn(),
  markRead: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: { findFirst: mocks.findConversation },
    supportMessage: { findFirst: mocks.findMessage },
  },
}));
vi.mock("@/lib/auth", () => ({
  verifyAuth: mocks.verifyAuth,
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: mocks.hasPermission,
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  markConversationReadForAdminUpTo: mocks.markRead,
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

const CONVERSATION_ID = "clx0000000000000000000001";
const MESSAGE_ID = "clx0000000000000000000002";

function request(body: unknown) {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}/read`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

const context = { params: Promise.resolve({ id: CONVERSATION_ID }) };

describe("POST /api/admin/customer-service/conversations/[id]/read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAuth.mockResolvedValue({
      id: "admin-1",
      email: "owner@test.com",
      name: "Owner",
      role: "owner",
      jti: "jti-1",
    });
    mocks.hasPermission.mockReturnValue(true);
    mocks.findConversation.mockResolvedValue({ id: CONVERSATION_ID });
    mocks.findMessage.mockResolvedValue({
      id: MESSAGE_ID,
      createdAt: new Date("2026-12-14T10:00:00.000Z"),
    });
    mocks.markRead.mockResolvedValue(0);
  });

  it("只把游标之前的用户消息标为已读", async () => {
    const response = await POST(request({ upToMessageId: MESSAGE_ID }), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.adminUnreadCount).toBe(0);
    expect(mocks.markRead).toHaveBeenCalledWith(
      CONVERSATION_ID,
      {
        id: MESSAGE_ID,
        createdAt: new Date("2026-12-14T10:00:00.000Z"),
      },
      {
        adminId: "admin-1",
        from: {
          id: MESSAGE_ID,
          createdAt: new Date("2026-12-14T10:00:00.000Z"),
        },
      }
    );
  });

  it("拒绝不属于该会话的游标", async () => {
    mocks.findMessage.mockResolvedValue(null);
    const response = await POST(request({ upToMessageId: MESSAGE_ID }), context);
    expect(response.status).toBe(400);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });

  it("拒绝缺少游标的请求", async () => {
    const response = await POST(request({}), context);
    expect(response.status).toBe(400);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });
});
