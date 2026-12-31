import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findAdmins: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  audit: vi.fn(),
  auditLogFindFirst: vi.fn(),
  listMessagesPage: vi.fn(),
  scheduleBrief: vi.fn(),
  transition: vi.fn(),
  messageCreate: vi.fn(),
  transaction: vi.fn(),
  findUniqueOrThrow: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: {
      findFirst: mocks.findFirst,
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: mocks.findUniqueOrThrow,
    },
    supportMessage: { create: mocks.messageCreate },
    $transaction: (...args: unknown[]) => mocks.transaction(...args),
    supportCsat: { findFirst: vi.fn().mockResolvedValue(null) },
    admin: { findMany: mocks.findAdmins },
    auditLog: { findFirst: mocks.auditLogFindFirst },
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
  SUPPORT_SENDER: { USER: "USER", SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
  listMessagesPage: mocks.listMessagesPage,
  markConversationReadForAdminTx: vi.fn().mockResolvedValue(0),
  hasAdvisorHumanAccess: (level: string) => level === "DIAMOND",
  serializeSupportMessageForAdmin: (message: {
    id: string;
    senderType: string;
    content: string;
    metadata: unknown;
    readByUserAt?: Date | null;
    createdAt: Date;
  }) => ({
    id: message.id,
    senderType: message.senderType,
    content: message.content,
    metadata: message.metadata ?? null,
    readByUserAt: message.readByUserAt?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
  }),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: mocks.audit,
  createAuditLogTx: mocks.audit,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));
vi.mock("@/lib/advisor-handoff-summary", () => ({
  scheduleAdvisorHandoffBrief: (...args: unknown[]) => mocks.scheduleBrief(...args),
}));
vi.mock("@/lib/support-conversation-state", () => ({
  transitionSupportConversation: (...args: unknown[]) => mocks.transition(...args),
  isSupportStateConflict: () => false,
}));

import { GET, PATCH } from "../route";

const CONVERSATION_ID = "clx0000000000000000000001";
const MESSAGE_ID = "clx0000000000000000000002";

function request(query = "") {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}${query}`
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
    userUnreadCount: 1,
    aiGeneratingAt: null,
    user: {
      id: "user-1",
      nickname: "测试用户",
      avatar: null,
      phone: "13800138000",
      status: "ACTIVE",
      membershipLevel: "DIAMOND",
    },
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: MESSAGE_ID,
    senderType: "USER",
    adminId: null,
    clientMessageId: null,
    content: "你好",
    metadata: null,
    readByUserAt: null,
    createdAt: new Date("2026-12-09T09:59:00.000Z"),
    ...overrides,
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
    mocks.findAdmins.mockResolvedValue([]);
    mocks.auditLogFindFirst.mockResolvedValue(null);
    mocks.listMessagesPage.mockResolvedValue({
      messages: [messageRow()],
      hasMore: false,
      nextCursor: null,
    });
  });

  it("默认不标记已读（轮询不产生写放大），返回 masked phone 与分页信息", async () => {
    const response = await GET(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.listMessagesPage).toHaveBeenCalledWith(CONVERSATION_ID, {
      beforeId: null,
      limit: 50,
    });
    expect(body.data.user.phone).not.toBe("13800138000");
    expect(body.data.conversation.adminUnreadCount).toBe(2);
    expect(body.data.history).toEqual({ hasMore: false, nextCursor: null });
    expect(body.data.actions).toEqual({
      canReply: true,
      canClaim: false,
      canRelease: false,
      canTransfer: false,
      canClose: true,
      canResumeAi: false,
    });
  });

  it("非钻石卡会话不允许人工回复", async () => {
    const silver = conversation();
    silver.user.membershipLevel = "SILVER";
    mocks.findFirst.mockResolvedValue(silver);

    const response = await GET(request(), context());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.actions.canReply).toBe(false);
  });

  it("GET 不再写已读（改由 POST /read 处理）", async () => {
    const response = await GET(request("?markRead=1"), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "advisor_conversation_view" })
    );
    expect(body.data.conversation.adminUnreadCount).toBe(2);
  });

  it("支持 before 游标分页并透传管理员姓名", async () => {
    mocks.listMessagesPage.mockResolvedValue({
      messages: [messageRow({ adminId: "admin-1", senderType: "ADMIN" })],
      hasMore: true,
      nextCursor: MESSAGE_ID,
    });
    mocks.findAdmins.mockResolvedValue([
      { id: "admin-1", name: "Owner", email: "owner@test.com" },
    ]);

    const response = await GET(request(`?before=${MESSAGE_ID}&limit=10`), context());
    const body = await response.json();

    expect(mocks.listMessagesPage).toHaveBeenCalledWith(CONVERSATION_ID, {
      beforeId: MESSAGE_ID,
      limit: 10,
    });
    expect(mocks.findAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["admin-1"] } } })
    );
    expect(body.data.messages[0].adminName).toBe("Owner");
    expect(body.data.history).toEqual({ hasMore: true, nextCursor: MESSAGE_ID });
  });

  it("无效游标返回 400", async () => {
    const response = await GET(request("?before=not-a-cuid"), context());
    expect(response.status).toBe(400);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("returns 404 when the conversation does not exist", async () => {
    mocks.findFirst.mockResolvedValue(null);

    const response = await GET(request(), context());

    expect(response.status).toBe(404);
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

describe("PATCH /api/admin/customer-service/conversations/[id]", () => {
  function patchRequest(body: unknown) {
    return new NextRequest(
      `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
  }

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
    mocks.messageCreate.mockResolvedValue({ createdAt: new Date("2026-12-09T10:00:00.000Z") });
    mocks.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          supportMessage: { create: mocks.messageCreate },
          supportConversation: { findUniqueOrThrow: mocks.findUniqueOrThrow },
        })
    );
    mocks.scheduleBrief.mockReturnValue(undefined);
  });

  it("重复结束已关闭会话时幂等返回，不追加系统消息", async () => {
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "CLOSED",
      closedAt: new Date("2026-12-09T10:00:00.000Z"),
    });

    const response = await PATCH(patchRequest({ action: "close" }), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      status: "CLOSED",
      closedAt: "2026-12-09T10:00:00.000Z",
      idempotent: true,
    });
  });

  it("重复恢复已在线 AI 会话时幂等返回", async () => {
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "AI_ACTIVE",
      closedAt: null,
    });

    const response = await PATCH(patchRequest({ action: "resume_ai" }), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      status: "AI_ACTIVE",
      closedAt: null,
      idempotent: true,
    });
  });

  it("恢复 AI 时提示已同步人工记录并预热交接摘要", async () => {
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "HUMAN_ACTIVE",
      closedAt: null,
      lastClosedAt: null,
      lastClosedByAdminId: null,
      stateVersion: 3,
      assignedAdminId: "admin-1",
    });
    mocks.transition.mockResolvedValue({ status: "AI_ACTIVE" });
    mocks.findUniqueOrThrow.mockResolvedValue({ status: "AI_ACTIVE", closedAt: null });

    const response = await PATCH(patchRequest({ action: "resume_ai" }), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ status: "AI_ACTIVE", closedAt: null });
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "已恢复 AI 顾问，已同步人工沟通记录，请继续描述您的问题。",
        }),
      })
    );
    expect(mocks.scheduleBrief).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it("关闭人工会话时提示已同步记录并预热交接摘要", async () => {
    const closedAt = new Date("2026-12-09T10:00:00.000Z");
    mocks.findFirst.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "HUMAN_ACTIVE",
      closedAt: null,
      lastClosedAt: null,
      lastClosedByAdminId: null,
      stateVersion: 3,
      assignedAdminId: "admin-1",
    });
    mocks.transition.mockResolvedValue({ status: "CLOSED" });
    mocks.findUniqueOrThrow.mockResolvedValue({ status: "CLOSED", closedAt });

    const response = await PATCH(patchRequest({ action: "close" }), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ status: "CLOSED", closedAt: closedAt.toISOString() });
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: expect.stringContaining("人工沟通记录已同步"),
        }),
      })
    );
    expect(mocks.scheduleBrief).toHaveBeenCalledWith(CONVERSATION_ID);
  });
});
