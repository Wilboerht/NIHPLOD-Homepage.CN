import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  markRead: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { supportConversation: { findFirst: mocks.findFirst } },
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
  SUPPORT_SENDER: { USER: "USER", SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
  serializeSupportMessage: (message: {
    id: string;
    senderType: string;
    content: string;
    metadata: unknown;
    createdAt: Date;
  }) => ({
    id: message.id,
    senderType: message.senderType,
    content: message.content,
    metadata: message.metadata ?? null,
    createdAt: message.createdAt.toISOString(),
  }),
  markConversationReadForAdmin: mocks.markRead,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET } from "../route";

const CONVERSATION_ID = "clx0000000000000000000001";

function request() {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}`
  );
}

function context() {
  return { params: Promise.resolve({ id: CONVERSATION_ID }) };
}

function conversation() {
  return {
    id: CONVERSATION_ID,
    status: "AI_ACTIVE",
    latestReportId: "report-12345678",
    lastMessageAt: new Date("2026-12-09T10:00:00.000Z"),
    lastUserMessageAt: new Date("2026-12-09T09:59:00.000Z"),
    lastAdminMessageAt: null,
    handoffRequestedAt: null,
    assignedAdminId: null,
    adminUnreadCount: 2,
    userUnreadCount: 0,
    user: {
      id: "user-1",
      nickname: "测试用户",
      avatar: null,
      phone: "13800138000",
      status: "ACTIVE",
      membershipLevel: "SILVER",
    },
    messages: [
      {
        id: "message-1",
        senderType: "USER",
        adminId: null,
        content: "你好",
        metadata: null,
        createdAt: new Date("2026-12-09T09:59:00.000Z"),
      },
    ],
  };
}

describe("GET /api/admin/customer-service/conversations/[id]", () => {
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
    mocks.findFirst.mockResolvedValue(conversation());
  });

  it("returns detail, masks phone, and marks the conversation read", async () => {
    const response = await GET(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CONVERSATION_ID, channel: "ADVISOR" },
      })
    );
    expect(mocks.markRead).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(body.data.user.phone).not.toBe("13800138000");
    expect(body.data.conversation.adminUnreadCount).toBe(0);
    expect(body.data.actions).toEqual({
      canReply: true,
      canClose: true,
      canResumeAi: false,
    });
  });

  it("returns 404 when the conversation does not exist", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const response = await GET(request(), context());

    expect(response.status).toBe(404);
    expect(mocks.markRead).not.toHaveBeenCalled();
  });

  it("returns 403 without support conversation read permission", async () => {
    mocks.hasPermission.mockReturnValue(false);

    const response = await GET(request(), context());

    expect(response.status).toBe(403);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("returns 401 without an admin session", async () => {
    mocks.verifyAuth.mockResolvedValue(null);

    const response = await GET(request(), context());

    expect(response.status).toBe(401);
  });
});
