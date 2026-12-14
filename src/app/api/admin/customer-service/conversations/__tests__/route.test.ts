import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  count: vi.fn(),
  findMany: vi.fn(),
  findAdmins: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: { count: mocks.count, findMany: mocks.findMany },
    admin: { findMany: mocks.findAdmins },
  },
}));
vi.mock("@/lib/auth", () => ({
  verifyAuth: mocks.verifyAuth,
  checkAdminRateLimit: (...args: unknown[]) => mocks.rateLimit(...args),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: mocks.hasPermission,
}));
vi.mock("@/lib/advisor-support", () => ({
  ADVISOR_CHANNEL: "ADVISOR",
  SUPPORT_STATUS: {
    AI_ACTIVE: "AI_ACTIVE",
    HUMAN_REQUESTED: "HUMAN_REQUESTED",
    HUMAN_ACTIVE: "HUMAN_ACTIVE",
    CLOSED: "CLOSED",
  },
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET } from "../route";

function request(query = "") {
  return new NextRequest(
    `https://nihplod.cn/api/admin/customer-service/conversations${query}`
  );
}

describe("GET /api/admin/customer-service/conversations", () => {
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
    mocks.rateLimit.mockResolvedValue(null);
    mocks.count.mockImplementation(({ where }: { where: Record<string, unknown> }) => {
      if (where.status === "HUMAN_REQUESTED") return Promise.resolve(2);
      if (where.adminUnreadCount) return Promise.resolve(3);
      return Promise.resolve(5);
    });
    mocks.findAdmins.mockResolvedValue([
      { id: "admin-1", name: "Owner", email: "owner@test.com" },
    ]);
    mocks.findMany.mockResolvedValue([
      {
        id: "conversation-1",
        status: "HUMAN_REQUESTED",
        adminUnreadCount: 2,
        handoffRequestedAt: new Date("2026-12-09T09:00:00.000Z"),
        lastMessageAt: new Date("2026-12-09T10:00:00.000Z"),
        latestReportId: null,
        assignedAdminId: "admin-1",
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
            senderType: "USER",
            content: "你好",
            createdAt: new Date("2026-12-09T10:00:00.000Z"),
          },
        ],
      },
    ]);
  });

  it("返回脱敏手机号、接待人与全局计数，并按管理员身份限流", async () => {
    const response = await GET(request("?unread=unread"));
    const body = await response.json();

    expect(response.status).toBe(200);
    // 匿名 IP 桶会被同办公室管理员共享，必须按 adminId 分桶
    expect(mocks.rateLimit).toHaveBeenCalledWith(
      expect.anything(),
      "support-conversations-read",
      "admin-1",
      expect.objectContaining({ maxRequests: 120 })
    );
    expect(body.data.items[0].user.phone).toBe("138****8000");
    expect(body.data.items[0].assignedAdminId).toBe("admin-1");
    expect(body.data.counts).toEqual({ unread: 3, handoff: 2, activeUnread: 3 });
    expect(body.data.pagination).toMatchObject({
      page: 1,
      pageSize: 20,
      // unread=unread 时 total 是过滤后的未读会话数（与全局 counts 不同）
      total: 3,
      totalPages: 1,
    });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          channel: "ADVISOR",
          adminUnreadCount: { gt: 0 },
        }),
      })
    );
  });

  it("支持手机号后 4-11 位搜索与完整手机号精确搜索", async () => {
    await GET(request("?search=8000"));
    const suffixWhere = mocks.findMany.mock.calls[0][0].where;
    const suffixUserOr = suffixWhere.OR.find((entry: { user?: unknown }) => entry.user)?.user.OR;
    expect(suffixUserOr).toEqual(
      expect.arrayContaining([{ phone: { endsWith: "8000" } }])
    );

    vi.clearAllMocks();
    mocks.verifyAuth.mockResolvedValue({
      id: "admin-1",
      email: "owner@test.com",
      name: "Owner",
      role: "owner",
      jti: "jti-1",
    });
    mocks.hasPermission.mockReturnValue(true);
    mocks.rateLimit.mockResolvedValue(null);
    mocks.count.mockResolvedValue(0);
    mocks.findMany.mockResolvedValue([]);
    await GET(request("?search=13800138000"));
    const fullWhere = mocks.findMany.mock.calls[0][0].where;
    const fullUserOr = fullWhere.OR.find((entry: { user?: unknown }) => entry.user)?.user.OR;
    expect(fullUserOr).toEqual(
      expect.arrayContaining([{ phone: { equals: "13800138000" } }])
    );
  });

  it("缺少查看权限时返回 403", async () => {
    mocks.hasPermission.mockReturnValue(false);

    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
