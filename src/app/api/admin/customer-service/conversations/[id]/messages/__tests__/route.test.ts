import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findMessage: vi.fn(),
  createMessage: vi.fn(),
  updateConversation: vi.fn(),
  updateMessages: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: { findFirst: mocks.findFirst },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({
        supportMessage: {
          create: mocks.createMessage,
          updateMany: mocks.updateMessages,
        },
        supportConversation: { update: mocks.updateConversation },
      })
    ),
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
  hasAdvisorHumanAccess: (level: string) => level === "DIAMOND",
  markConversationReadForAdminTx: vi.fn().mockResolvedValue(0),
  markConversationReadForAdminUpToTx: vi.fn().mockResolvedValue(0),
  SUPPORT_SENDER: { ADMIN: "ADMIN", USER: "USER", SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
}));
vi.mock("@/lib/support-conversation-state", () => ({
  claimSupportConversation: vi.fn().mockResolvedValue({
    id: "conversation-1",
    status: "HUMAN_ACTIVE",
    stateVersion: 2,
    assignedAdminId: "admin-1",
    assignedAdminAt: new Date(),
  }),
  isSupportStateConflict: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/audit", () => ({ createAuditLogTx: mocks.audit }));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));
vi.mock("@/lib/support-reply-notify", () => ({
  notifyAdvisorHumanReply: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

const CONVERSATION_ID = "clx0000000000000000000001";

function request(content = "您好，我来帮您处理") {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }
  );
}

function context() {
  return { params: Promise.resolve({ id: CONVERSATION_ID }) };
}

describe("POST /api/admin/customer-service/conversations/[id]/messages", () => {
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
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "AI_ACTIVE",
      user: { membershipLevel: "DIAMOND" },
    });
    mocks.createMessage.mockResolvedValue({
      id: "message-1",
      senderType: "ADMIN",
      adminId: "admin-1",
      content: "您好，我来帮您处理",
      createdAt: new Date("2026-12-09T10:00:00.000Z"),
    });
    mocks.updateConversation.mockResolvedValue({});
    mocks.updateMessages.mockResolvedValue({ count: 1 });
  });

  it("clears handoff and records an auditable reply", async () => {
    const response = await POST(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.updateConversation).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastMessageAt: expect.any(Date),
          lastAdminMessageAt: expect.any(Date),
          userUnreadCount: { increment: 1 },
        }),
      })
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "advisor_conversation_reply",
        targetId: CONVERSATION_ID,
        adminId: "admin-1",
      })
    );
    expect(body.data.message.content).toBe("您好，我来帮您处理");
  });

  it("rejects empty content", async () => {
    const response = await POST(request("   "), context());
    expect(response.status).toBe(400);
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it("拒绝非钻石卡会话的人工接管", async () => {
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "AI_ACTIVE",
      user: { membershipLevel: "GOLD" },
    });
    const response = await POST(request(), context());
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("ADVISOR_HUMAN_MEMBER_REQUIRED");
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it("requires support conversation write permission", async () => {
    mocks.hasPermission.mockReturnValue(false);
    const response = await POST(request(), context());
    expect(response.status).toBe(403);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });
});
