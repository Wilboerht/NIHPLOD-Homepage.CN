import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockLoadMember = vi.fn();
const mockGetConversation = vi.fn();
const mockListRecent = vi.fn();
const mockHasAiConsent = vi.fn();
const mockRequestAdvisorChat = vi.fn();
const mockGetImageQuota = vi.fn();
const mockReadAttachmentRefs = vi.fn();
const mockReadImage = vi.fn();
const mockNotifyHandoff = vi.fn();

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
  notifySupportHandoff: (...args: unknown[]) => mockNotifyHandoff(...args),
}));
vi.mock("@/lib/advisor-consent", () => ({
  ADVISOR_AI_CONSENT_NOTICE: "notice",
  ADVISOR_AI_CONSENT_NOTICE_HASH: "notice-hash-current",
  ADVISOR_AI_CONSENT_VERSION: "2026-12-09",
  hasAdvisorAiConsent: (...args: unknown[]) => mockHasAiConsent(...args),
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  ADVISOR_HANDOFF_MESSAGE: "已转人工",
  ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE: "AI 看图额度已用完",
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
    prismaMock.supportChatAttachment.findUnique.mockResolvedValue(null);
    prismaMock.supportChatAttachment.update.mockResolvedValue({});
    prismaMock.supportChatAttachment.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.supportConversation.findUnique.mockResolvedValue({ status: "AI_ACTIVE" });
    prismaMock.advisorProfile.findUnique.mockResolvedValue(null);
    prismaMock.advisorProfile.upsert.mockResolvedValue({});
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

    const res = await POST(request({ content: "你好", clientMessageId: "c_1234567890" }));

    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error.code).toBe("ADVISOR_AI_BUSY");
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
      }),
      expect.objectContaining({ timeoutMs: 90000 })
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

  it("AI 看图额度用尽时图片转人工且不调用 AI", async () => {
    const attachmentId = "clx1234567890abcdefghijk";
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
  });
});
