import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockLoadMember = vi.fn();
const mockGetConversation = vi.fn();
const mockListRecent = vi.fn();
const mockHasAiConsent = vi.fn();
const mockRequestAdvisorChat = vi.fn();

const prismaMock = vi.hoisted(() => ({
  supportMessage: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    findMany: vi.fn(),
  },
  supportConversation: {
    update: vi.fn(),
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findUnique: vi.fn(),
  },
  advisorProfile: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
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
    (handler: (request: NextRequest, user: { id: string }) => Promise<Response>) =>
    (request: NextRequest) =>
      handler(request, { id: "user-1" }),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/advisor-internal", () => ({
  requestAdvisorChat: (...args: unknown[]) => mockRequestAdvisorChat(...args),
}));
vi.mock("@/lib/support-notify", () => ({
  notifySupportHandoff: vi.fn(),
}));
vi.mock("@/lib/advisor-consent", () => ({
  ADVISOR_AI_CONSENT_NOTICE: "notice",
  ADVISOR_AI_CONSENT_NOTICE_HASH: "notice-hash-current",
  ADVISOR_AI_CONSENT_VERSION: "2026-12-09",
  hasAdvisorAiConsent: (...args: unknown[]) => mockHasAiConsent(...args),
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_HANDOFF_MESSAGE: "已转人工",
  advisorAuthOptions: () => ({}),
  buildAdvisorHistory: vi.fn(),
  getOrCreateAdvisorConversation: (...args: unknown[]) => mockGetConversation(...args),
  hasAdvisorAccess: (level: string) => level !== "REGULAR",
  isAdvisorHandoffRequest: (text: string) => /转人工|人工客服/.test(text),
  isSupportReportId: (value: unknown) =>
    typeof value === "string" && /^[0-9A-Za-z-]{8,128}$/.test(value),
  listRecentMessages: (...args: unknown[]) => mockListRecent(...args),
  loadAdvisorMember: (...args: unknown[]) => mockLoadMember(...args),
  markConversationReadForUser: vi.fn(),
  mergeProfileData: vi.fn(),
  profileJson: vi.fn(),
  readProfileData: vi.fn(),
  sanitizeProfilePatch: vi.fn(),
  serializeSupportMessage: (message: {
    id: string;
    senderType: string;
    clientMessageId?: string | null;
    content: string;
    createdAt: Date;
  }) => ({
    id: message.id,
    senderType: message.senderType,
    clientMessageId: message.clientMessageId ?? null,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
  }),
  SUPPORT_SENDER: { USER: "USER", AI: "AI", ADMIN: "ADMIN", SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
}));

import { POST } from "@/app/api/advisor/chat/messages/route";

function request(body: unknown) {
  return new NextRequest("https://nihplod.cn/api/advisor/chat/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const message = {
  id: "m1",
  senderType: "USER",
  clientMessageId: "c_1234567890",
  content: "你好",
  metadata: null,
  adminId: null,
  createdAt: new Date("2026-12-10T00:00:00.000Z"),
};

describe("advisor messages POST", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadMember.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      membershipLevel: "SILVER",
      nickname: "n",
    });
    prismaMock.$transaction.mockImplementation(async (callback: (tx: typeof prismaMock) => unknown) =>
      callback(prismaMock)
    );
    prismaMock.supportMessage.findUnique.mockResolvedValue(null);
    prismaMock.supportMessage.findFirst.mockResolvedValue(null);
    prismaMock.supportMessage.create.mockResolvedValue(message);
    prismaMock.supportConversation.update.mockResolvedValue({ id: "c1", status: "HUMAN_ACTIVE" });
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "HUMAN_ACTIVE",
      latestReportId: "report-12345678",
      lastMessageAt: message.createdAt,
    });
    mockListRecent.mockResolvedValue([message]);
    mockHasAiConsent.mockResolvedValue(false);
  });

  it("人工接待中不要求 AI 同意，消息落库并持久化报告 ID", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "HUMAN_ACTIVE",
      userUnreadCount: 0,
    });
    // 人工接待中条件状态更新不命中（status 不在 AI_ACTIVE/CLOSED），走非状态字段更新
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 0 });

    const res = await POST(
      request({
        content: "你好",
        clientMessageId: "c_1234567890",
        reportSessionId: "report-12345678",
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.aiSkipped).toBe(true);
    expect(mockHasAiConsent).not.toHaveBeenCalled();
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
    expect(prismaMock.supportConversation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ latestReportId: "report-12345678" }),
      })
    );
  });

  it("AI 模式未同意 AI 处理说明时拒绝（不落库、不调用 AI）", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });

    const res = await POST(
      request({ content: "你好", clientMessageId: "c_1234567890" })
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_CONSENT_REQUIRED");
    expect(prismaMock.supportMessage.create).not.toHaveBeenCalled();
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
  });

  it("AI 生成锁被占用时返回 429 且不重复调用 AI", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(true);
    prismaMock.supportConversation.updateMany
      // 第一次：消息落库时的状态条件更新
      .mockResolvedValueOnce({ count: 1 })
      // 第二次：抢占 AI 生成锁失败（其他请求正在生成）
      .mockResolvedValueOnce({ count: 0 });
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      latestReportId: null,
      lastMessageAt: message.createdAt,
    });

    const res = await POST(
      request({ content: "你好", clientMessageId: "c_1234567890" })
    );

    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_BUSY");
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
  });
});
