import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  findConversation: vi.fn(),
  txMessageCreate: vi.fn(),
  txConversationUpdate: vi.fn(),
  txConversationFindFirst: vi.fn(),
  claim: vi.fn(),
  audit: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: { findFirst: mocks.findConversation },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        supportMessage: { create: mocks.txMessageCreate },
        supportConversation: {
          update: mocks.txConversationUpdate,
          findFirst: mocks.txConversationFindFirst,
        },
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
vi.mock("@/lib/audit", () => ({ createAuditLogTx: mocks.audit }));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: vi.fn(),
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  hasAdvisorHumanAccess: (level: string) => level === "DIAMOND",
  SUPPORT_SENDER: { SYSTEM: "SYSTEM" },
}));
vi.mock("@/lib/support-conversation-state", () => ({
  claimSupportConversation: mocks.claim,
  isSupportStateConflict: vi.fn().mockReturnValue(false),
  SupportAdminCapacityError: class SupportAdminCapacityError extends Error {
    code = "SUPPORT_ADMIN_CAPACITY";
    limit = 5;
    constructor() {
      super("capacity");
    }
  },
  SupportQueueOrderError: class SupportQueueOrderError extends Error {
    code = "SUPPORT_QUEUE_ORDER";
    constructor() {
      super("queue");
    }
  },
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";
import { SupportAdminCapacityError } from "@/lib/support-conversation-state";

const CONVERSATION_ID = "clx0000000000000000000001";
const context = { params: Promise.resolve({ id: CONVERSATION_ID }) };

function request() {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations/${CONVERSATION_ID}/claim`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
  );
}

describe("POST claim", () => {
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
    mocks.findConversation.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "HUMAN_REQUESTED",
      stateVersion: 1,
      user: { membershipLevel: "DIAMOND" },
    });
    mocks.claim.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "HUMAN_ACTIVE",
      previousStatus: "HUMAN_REQUESTED",
      stateVersion: 2,
      assignedAdminId: "admin-1",
      assignedAdminAt: new Date(),
    });
    mocks.txMessageCreate.mockResolvedValue({
      id: "message-1",
      createdAt: new Date("2026-12-14T10:00:00Z"),
    });
    mocks.txConversationUpdate.mockResolvedValue({});
    mocks.audit.mockResolvedValue(undefined);
  });

  it("claims and writes a system message + audit", async () => {
    const response = await POST(request(), context);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.data.status).toBe("HUMAN_ACTIVE");
    expect(mocks.claim).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ conversationId: CONVERSATION_ID, adminId: "admin-1" })
    );
    expect(mocks.txMessageCreate).toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "advisor_conversation_claim" })
    );
  });

  it("rejects non-diamond conversations", async () => {
    mocks.findConversation.mockResolvedValue({
      id: CONVERSATION_ID,
      status: "HUMAN_REQUESTED",
      stateVersion: 1,
      user: { membershipLevel: "GOLD" },
    });
    const response = await POST(request(), context);
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("ADVISOR_HUMAN_MEMBER_REQUIRED");
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("maps capacity errors to 409", async () => {
    mocks.claim.mockRejectedValue(new SupportAdminCapacityError(5));
    const response = await POST(request(), context);
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body.error.code).toBe("SUPPORT_ADMIN_CAPACITY");
  });
});
