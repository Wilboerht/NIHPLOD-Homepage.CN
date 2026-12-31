import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  loadMember: vi.fn(),
  getConversation: vi.fn(),
  rateLimit: vi.fn(),
  transaction: vi.fn(),
  messageCreate: vi.fn(),
  findStatus: vi.fn(),
  transition: vi.fn(),
  scheduleBrief: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (...args: unknown[]) => mocks.transaction(...args),
  },
}));
vi.mock("@/lib/auth", () => ({
  withUserOrOAuthAuth:
    (handler: (request: NextRequest, payload: { id: string }) => Promise<Response>) =>
    (request: NextRequest) =>
      handler(request, { id: "user-1" }),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: (...args: unknown[]) => mocks.rateLimit(...args),
}));
vi.mock("@/lib/advisor-support", () => ({
  advisorAuthOptions: () => ({}),
  getOrCreateAdvisorConversation: (...args: unknown[]) => mocks.getConversation(...args),
  hasAdvisorAccess: () => true,
  loadAdvisorMember: (...args: unknown[]) => mocks.loadMember(...args),
  SUPPORT_SENDER: { SYSTEM: "SYSTEM" },
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
}));
vi.mock("@/lib/support-conversation-state", () => ({
  transitionSupportConversation: (...args: unknown[]) => mocks.transition(...args),
  isSupportStateConflict: () => false,
}));
vi.mock("@/lib/advisor-handoff-summary", () => ({
  scheduleAdvisorHandoffBrief: (...args: unknown[]) => mocks.scheduleBrief(...args),
}));

import { POST } from "../route";

function request() {
  return new NextRequest("https://nihplod.cn/api/advisor/chat/handoff/cancel", {
    method: "POST",
  });
}

describe("POST /api/advisor/chat/handoff/cancel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadMember.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      membershipLevel: "DIAMOND",
    });
    mocks.rateLimit.mockResolvedValue({ success: true });
    mocks.messageCreate.mockResolvedValue({});
    mocks.transaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) =>
        callback({
          supportMessage: { create: mocks.messageCreate },
          supportConversation: { findUnique: mocks.findStatus },
        })
    );
    mocks.scheduleBrief.mockReturnValue(undefined);
    mocks.findStatus.mockResolvedValue({ status: "HUMAN_ACTIVE" });
  });

  it("结束人工服务后同步摘要预热并提示已同步沟通记录", async () => {
    mocks.getConversation.mockResolvedValue({ id: "c1", status: "HUMAN_ACTIVE" });
    mocks.findStatus.mockResolvedValue({ status: "HUMAN_ACTIVE" });
    mocks.transition.mockResolvedValue({ status: "AI_ACTIVE" });

    const res = await POST(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.status).toBe("AI_ACTIVE");
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          senderType: "SYSTEM",
          content: expect.stringContaining("已同步人工沟通记录"),
        }),
      })
    );
    expect(mocks.scheduleBrief).toHaveBeenCalledWith("c1");
  });

  it("取消排队不预热人工摘要，保持原文案", async () => {
    mocks.getConversation.mockResolvedValue({ id: "c1", status: "HUMAN_REQUESTED" });
    mocks.findStatus.mockResolvedValue({ status: "HUMAN_REQUESTED" });
    mocks.transition.mockResolvedValue({ status: "AI_ACTIVE" });

    const res = await POST(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.status).toBe("AI_ACTIVE");
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          content: "已取消转人工，AI 顾问继续为您服务。",
        }),
      })
    );
    expect(mocks.scheduleBrief).not.toHaveBeenCalled();
  });

  it("已在 AI 模式时幂等返回且不写系统消息", async () => {
    mocks.getConversation.mockResolvedValue({ id: "c1", status: "AI_ACTIVE" });

    const res = await POST(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.status).toBe("AI_ACTIVE");
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.scheduleBrief).not.toHaveBeenCalled();
  });
});
