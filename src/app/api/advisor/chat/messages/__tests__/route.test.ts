import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockLoadMember = vi.fn();
const mockGetConversation = vi.fn();
const mockListRecent = vi.fn();
const mockHasAiConsent = vi.fn();
const mockRequestAdvisorChat = vi.fn();
const mockAdvisorRequest = vi.fn();
const mockGetImageQuota = vi.fn();
const mockReadAttachmentRefs = vi.fn();
const mockReadImage = vi.fn();
const mockNotifyHandoff = vi.fn();
const mockEnsureHandoff = vi.fn();
const mockClearHandoff = vi.fn();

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
  supportChatAttachment: {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  advisorProfile: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  $queryRaw: vi.fn().mockResolvedValue([]),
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
  advisorRequest: (...args: unknown[]) => mockAdvisorRequest(...args),
}));
vi.mock("@/lib/support-notify", () => ({
  notifySupportHandoff: (...args: unknown[]) => mockNotifyHandoff(...args),
}));
vi.mock("@/lib/advisor-handoff-summary", () => ({
  ensureAdvisorHandoffBrief: (...args: unknown[]) => mockEnsureHandoff(...args),
  clearAdvisorHandoffBrief: (...args: unknown[]) => mockClearHandoff(...args),
  scheduleAdvisorHandoffBrief: vi.fn(),
}));
vi.mock("@/lib/advisor-consent", () => ({
  ADVISOR_AI_CONSENT_NOTICE: "notice",
  ADVISOR_AI_CONSENT_NOTICE_HASH: "notice-hash-current",
  ADVISOR_AI_CONSENT_VERSION: "2026-12-09",
  hasAdvisorAiConsent: (...args: unknown[]) => mockHasAiConsent(...args),
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_AI_FAILURE_HANDOFF_MESSAGE: "AI 暂时无法回复，已转人工",
  ADVISOR_CHANNEL: "ADVISOR",
  ADVISOR_HANDOFF_MESSAGE: "已转人工",
  ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE: "AI 看图额度已用完",
  advisorAuthOptions: () => ({}),
  buildAdvisorHandoffMessage: (kind: string) => `handoff:${kind}`,
  buildAdvisorHistory: vi.fn(),
  buildAdvisorHistoryUpTo: vi.fn().mockResolvedValue([]),
  getOrCreateAdvisorConversation: (...args: unknown[]) => mockGetConversation(...args),
  getAdvisorQueuePosition: vi.fn().mockResolvedValue(null),
  getAdvisorCsatState: vi
    .fn()
    .mockResolvedValue({ pending: false, currentRated: false, latest: null }),
  hasAdvisorAccess: (level: string) => level !== "REGULAR",
  hasAdvisorHumanAccess: (level: string) => level === "DIAMOND",
  isAdvisorHandoffRequest: (text: string) => /转人工|人工客服/.test(text),
  isSupportReportId: (value: unknown) =>
    typeof value === "string" && /^[0-9A-Za-z-]{8,128}$/.test(value),
  listRecentMessages: (...args: unknown[]) => mockListRecent(...args),
  loadAdvisorMember: (...args: unknown[]) => mockLoadMember(...args),
  markConversationReadForUser: vi.fn(),
  markConversationReadForUserUpTo: vi.fn(),
  markConversationReadForAdminTx: vi.fn(),
  mergeProfileData: () => ({}),
  profileJson: () => ({}),
  readProfileData: () => ({}),
  sanitizeProfilePatch: () => ({}),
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
vi.mock("@/lib/support-chat-media", () => ({
  buildSupportChatAttachmentMetadata: (refs: unknown[]) => ({ attachments: refs }),
  getSupportChatImageQuota: (...args: unknown[]) => mockGetImageQuota(...args),
  isValidSupportChatAttachmentId: (value: unknown) =>
    typeof value === "string" && /^[0-9A-Za-z_-]{8,64}$/.test(value),
  readSupportChatAttachmentRefs: (...args: unknown[]) => mockReadAttachmentRefs(...args),
  readSupportChatImageObject: (...args: unknown[]) => mockReadImage(...args),
}));
vi.mock("@/lib/support-chat-quota", () => ({
  getSupportChatImageQuota: (...args: unknown[]) => mockGetImageQuota(...args),
  SupportChatLimitError: class SupportChatLimitError extends Error {
    code: string;
    constructor(code = "CHAT_LIMIT") {
      super(code);
      this.code = code;
    }
  },
  withSupportChatUserLock: (_userId: string, fn: (tx: typeof prismaMock) => unknown) =>
    fn(prismaMock),
  assertSupportChatMessageAllowedTx: vi.fn().mockResolvedValue(undefined),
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
    prismaMock.$transaction.mockImplementation(
      async (callback: (tx: typeof prismaMock) => unknown) => callback(prismaMock)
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
    mockGetImageQuota.mockResolvedValue({
      limit: 5,
      used: 0,
      remaining: 5,
      resetAt: "2026-12-11T16:00:00.000Z",
    });
    mockReadAttachmentRefs.mockReturnValue([]);
    mockReadImage.mockResolvedValue(null);
    mockNotifyHandoff.mockResolvedValue(undefined);
    mockEnsureHandoff.mockReset().mockResolvedValue(null);
    mockClearHandoff.mockReset().mockResolvedValue(undefined);
    prismaMock.supportChatAttachment.findUnique.mockResolvedValue(null);
    prismaMock.supportChatAttachment.update.mockResolvedValue({});
    prismaMock.supportChatAttachment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportConversation.findUnique.mockResolvedValue({ status: "AI_ACTIVE" });
    prismaMock.advisorProfile.findUnique.mockResolvedValue(null);
    prismaMock.advisorProfile.upsert.mockResolvedValue({});
    mockAdvisorRequest.mockImplementation(async (_path: string, opts?: { query?: { userId?: string; sessionId?: string } }) => ({
      ok: true,
      status: 200,
      data: {
        owned: true,
        disabled: false,
        sessionId: opts?.query?.sessionId,
      },
    }));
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

    const res = await POST(request({ content: "你好", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_CONSENT_REQUIRED");
    expect(prismaMock.supportMessage.create).not.toHaveBeenCalled();
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
  });

  it("消息长度上限 4000：2001 字通过校验，4001 字拒绝", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });

    const tooLong = await POST(
      request({ content: "a".repeat(4001), clientMessageId: "c_1234567890" })
    );
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).error.code).toBe("INVALID_CONTENT");

    const longAccepted = await POST(
      request({ content: "a".repeat(2001), clientMessageId: "c_1234567890" })
    );
    expect(longAccepted.status).toBe(403);
    expect((await longAccepted.json()).error.code).toBe("ADVISOR_AI_CONSENT_REQUIRED");
  });

  it("非钻石卡请求人工被拒绝且不落用户消息", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });

    const res = await POST(request({ content: "转人工", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_HUMAN_MEMBER_REQUIRED");
    expect(prismaMock.supportMessage.create).not.toHaveBeenCalled();
    expect(mockNotifyHandoff).not.toHaveBeenCalled();
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
  });

  it("AI 生成锁被占用时返回 429 且不重复调用 AI", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(true);
    // 消息落库前先抢 AI 锁；锁被占用时返回 429，且不落用户消息。
    prismaMock.supportConversation.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await POST(request({ content: "你好", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_BUSY");
    expect(prismaMock.supportMessage.create).not.toHaveBeenCalled();
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
  });

  it("图片消息绑定后携带 data URL 调用 AI，并标记 aiProcessed", async () => {
    const attachmentId = "clx1234567890abcdefghijk";
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(true);
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      latestReportId: null,
      lastMessageAt: message.createdAt,
    });
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportChatAttachment.findUnique
      .mockResolvedValueOnce({
        id: attachmentId,
        userId: "user-1",
        uploadedByAdminId: null,
        status: "PENDING",
        width: 100,
        height: 80,
      })
      .mockResolvedValueOnce({
        objectKey: "private-local:chat-images/user-1/a.webp",
        status: "ATTACHED",
        messageId: message.id,
      });
    mockReadImage.mockResolvedValue({
      buffer: Buffer.from("fake-webp"),
      contentType: "image/webp",
    });
    mockRequestAdvisorChat.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        reply: "看图回复",
        profilePatch: {},
        reportUsed: false,
        usage: { provider: "qwen", model: "qwen3-vl-plus" },
      },
    });

    const res = await POST(
      request({
        content: "",
        clientMessageId: "c_1234567890",
        attachmentId,
      })
    );

    expect(res.status).toBe(200);
    expect(mockRequestAdvisorChat).toHaveBeenCalledWith(
      expect.objectContaining({
        imageDataUrl: expect.stringContaining("data:image/webp;base64,"),
        membershipLevel: "SILVER",
        humanAdvisor: false,
        humanService: expect.objectContaining({
          open: expect.any(Boolean),
          label: expect.any(String),
        }),
        serverTime: expect.any(String),
      }),
      expect.objectContaining({ timeoutMs: 92000 })
    );
    expect(prismaMock.supportChatAttachment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: attachmentId, status: "PENDING" }),
        data: expect.objectContaining({ status: "ATTACHED" }),
      })
    );
    expect(prismaMock.supportChatAttachment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiProcessed: true, aiProcessedAt: expect.any(Date) }),
      })
    );
  });

  it("AI 失败时默认自动转人工并返回成功状态", async () => {
    mockLoadMember.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      membershipLevel: "DIAMOND",
      nickname: "n",
    });
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(true);
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      stateVersion: 0,
      latestReportId: null,
      lastMessageAt: message.createdAt,
      assignedAdminId: null,
      assignedAdminAt: null,
    });
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportConversation.findUnique.mockResolvedValue({ status: "AI_ACTIVE" });
    mockRequestAdvisorChat.mockResolvedValue({
      ok: false,
      status: 502,
      code: "AI_FAILED",
      message: "AI 失败",
    });

    const res = await POST(request({ content: "你好", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.aiSkipped).toBe(true);
    expect(body.data.aiFailed).toBe(true);
    expect(body.data.aiSkipReason).toBe("AI_FAILURE");
    expect(mockNotifyHandoff).toHaveBeenCalled();
    expect(mockClearHandoff).toHaveBeenCalledWith("c1");
  });

  it("AI 请求前确保人工交接摘要并注入上下文", async () => {
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(true);
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      stateVersion: 0,
      latestReportId: null,
      lastMessageAt: message.createdAt,
      assignedAdminId: null,
      assignedAdminAt: null,
    });
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 1 });
    mockEnsureHandoff.mockResolvedValue({
      overview: "人工建议先修护屏障",
      confirmedFacts: ["客户是干性皮肤"],
      humanAdvice: ["先停用酸类"],
      planAndProducts: [],
      followUps: [],
      imageNotes: [],
    });
    mockRequestAdvisorChat.mockResolvedValue({
      ok: true,
      status: 200,
      data: { reply: "结合人工建议继续", profilePatch: {}, reportUsed: false },
    });

    const res = await POST(request({ content: "那我现在用什么？", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(200);
    expect(mockEnsureHandoff).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({ timeoutMs: 4500, requestId: "c_1234567890" })
    );
    expect(mockRequestAdvisorChat).toHaveBeenCalledWith(
      expect.objectContaining({
        handoffSummary: expect.objectContaining({
          overview: "人工建议先修护屏障",
          confirmedFacts: ["客户是干性皮肤"],
        }),
      }),
      expect.any(Object)
    );
  });

  it("AI 看图额度用尽时图片转人工且不调用 AI", async () => {
    const attachmentId = "clx1234567890abcdefghijk";
    mockLoadMember.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      membershipLevel: "DIAMOND",
      nickname: "n",
    });
    mockGetConversation.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      userUnreadCount: 0,
    });
    mockHasAiConsent.mockResolvedValue(false);
    mockGetImageQuota.mockResolvedValue({
      limit: 5,
      used: 5,
      remaining: 0,
      resetAt: "2026-12-11T16:00:00.000Z",
    });
    prismaMock.supportConversation.findUniqueOrThrow.mockResolvedValue({
      id: "c1",
      status: "AI_ACTIVE",
      latestReportId: null,
      lastMessageAt: message.createdAt,
    });
    prismaMock.supportConversation.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportChatAttachment.findUnique.mockResolvedValue({
      id: attachmentId,
      userId: "user-1",
      uploadedByAdminId: null,
      status: "PENDING",
      width: 100,
      height: 80,
    });

    const res = await POST(
      request({
        content: "",
        clientMessageId: "c_1234567890",
        attachmentId,
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.aiSkipReason).toBe("AI_IMAGE_QUOTA");
    expect(body.data.handoffRequested).toBe(true);
    expect(mockRequestAdvisorChat).not.toHaveBeenCalled();
    expect(mockHasAiConsent).not.toHaveBeenCalled();
    expect(mockNotifyHandoff).toHaveBeenCalled();
    expect(mockClearHandoff).toHaveBeenCalledWith("c1");
  });
});
