import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, hasPermissionMock } = vi.hoisted(() => ({
  prismaMock: {
    contactMessage: { count: vi.fn() },
    supportConversation: { count: vi.fn() },
    accountDeletionRequest: { count: vi.fn() },
    spentAdjustmentApplication: { count: vi.fn() },
    pointRedemption: { count: vi.fn() },
    jobApplication: { count: vi.fn() },
    adminApprovalRequest: { count: vi.fn() },
    webhookDeliveryFailure: { count: vi.fn() },
    backchannelLogoutFailure: { count: vi.fn() },
    cronTaskRun: { count: vi.fn() },
    emailMessage: { count: vi.fn() },
    emailAccount: { count: vi.fn() },
    notificationOutbox: { count: vi.fn() },
    emailSendJob: { count: vi.fn() },
    systemAlertDismissal: { findMany: vi.fn() },
  },
  hasPermissionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: prismaMock, prisma: prismaMock }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn().mockResolvedValue({
    id: "admin-1",
    email: "owner@test.com",
    name: "Owner",
    role: "owner",
  }),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: (...args: unknown[]) => hasPermissionMock(...args),
  canReadBaComplaints: (...args: unknown[]) => hasPermissionMock(...args),
}));
vi.mock("@/lib/ba-internal", () => ({
  fetchBaPendingComplaintsCount: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { fetchBaPendingComplaintsCount } from "@/lib/ba-internal";
import { GET } from "../route";

describe("GET /api/admin/nav-counts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.contactMessage.count.mockResolvedValue(3);
    prismaMock.supportConversation.count.mockResolvedValue(1);
    prismaMock.accountDeletionRequest.count.mockResolvedValue(2);
    prismaMock.spentAdjustmentApplication.count.mockResolvedValue(5);
    prismaMock.pointRedemption.count.mockResolvedValue(4);
    prismaMock.jobApplication.count.mockResolvedValue(6);
    prismaMock.adminApprovalRequest.count.mockResolvedValue(1);
    prismaMock.webhookDeliveryFailure.count.mockResolvedValue(0);
    prismaMock.backchannelLogoutFailure.count.mockResolvedValue(0);
    prismaMock.cronTaskRun.count.mockResolvedValue(0);
    prismaMock.emailMessage.count.mockResolvedValue(0);
    prismaMock.emailAccount.count.mockResolvedValue(0);
    prismaMock.notificationOutbox.count.mockResolvedValue(0);
    prismaMock.emailSendJob.count.mockResolvedValue(0);
    prismaMock.systemAlertDismissal.findMany.mockResolvedValue([]);
    hasPermissionMock.mockReturnValue(true);
  });

  it("返回留言/注销失败/消费待审核/兑换待履约/简历待处理数量", async () => {
    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual({
      messages: 3,
      supportConversations: 2,
      supportHandoff: 1,
      supportActiveUnread: 1,
      baComplaints: 0,
      accountDeletions: 2,
      spentAdjustments: 5,
      pointRedemptions: 4,
      redemptionAfterSales: 4,
      applications: 6,
      approvals: 1,
      emailUnread: 0,
      generatedAt: expect.any(String),
      systemAlerts: [
        {
          key: "account-deletions",
          label: "注销执行失败",
          count: 2,
          href: "/admin/account-deletions",
          severity: "danger",
        },
        {
          key: "approvals-expiring",
          label: "审批即将过期",
          count: 1,
          href: "/admin/approvals?status=PENDING&expiring=1",
          severity: "warning",
        },
      ],
      systemAlertsDismissed: 0,
      systemAlertsDismissedSelf: 0,
      systemAlertsDismissedGlobal: 0,
    });
    expect(prismaMock.supportConversation.count).toHaveBeenCalledWith({
      where: { channel: "ADVISOR", status: "HUMAN_REQUESTED" },
    });
    expect(prismaMock.accountDeletionRequest.count).toHaveBeenCalledWith({
      where: { status: "FAILED" },
    });
    // 导航计数与告警共用一个失败计数结果，不应重复查询
    expect(prismaMock.accountDeletionRequest.count).toHaveBeenCalledTimes(1);
    expect(prismaMock.spentAdjustmentApplication.count).toHaveBeenCalledWith({
      where: { status: "PENDING" },
    });
    expect(prismaMock.pointRedemption.count).toHaveBeenCalledWith({
      where: { status: "PENDING" },
    });
    expect(prismaMock.jobApplication.count).toHaveBeenCalledWith({
      where: { status: "pending" },
    });
    expect(prismaMock.adminApprovalRequest.count).toHaveBeenCalledWith({
      where: { status: "PENDING", expiresAt: { gt: expect.any(Date) } },
    });
  });

  it("无对应权限的模块返回 0 且不查询数据", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "messages:read";
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(body.data).toEqual({
      messages: 3,
      supportConversations: 0,
      supportHandoff: 0,
      supportActiveUnread: 0,
      baComplaints: 0,
      accountDeletions: 0,
      spentAdjustments: 0,
      pointRedemptions: 0,
      redemptionAfterSales: 0,
      applications: 0,
      approvals: 0,
      emailUnread: 0,
      generatedAt: expect.any(String),
      systemAlerts: [],
      systemAlertsDismissed: 0,
      systemAlertsDismissedSelf: 0,
      systemAlertsDismissedGlobal: 0,
    });
    expect(prismaMock.accountDeletionRequest.count).not.toHaveBeenCalled();
    expect(prismaMock.supportConversation.count).not.toHaveBeenCalled();
    expect(prismaMock.spentAdjustmentApplication.count).not.toHaveBeenCalled();
    expect(prismaMock.pointRedemption.count).not.toHaveBeenCalled();
    expect(prismaMock.jobApplication.count).not.toHaveBeenCalled();
    expect(prismaMock.adminApprovalRequest.count).not.toHaveBeenCalled();
    expect(fetchBaPendingComplaintsCount).not.toHaveBeenCalled();
  });

  it("事务通知死信与长期积压合并进入系统告警", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "notifications:read";
    });
    prismaMock.notificationOutbox.count.mockResolvedValueOnce(2).mockResolvedValueOnce(3);

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(prismaMock.notificationOutbox.count.mock.calls[1][0]).toMatchObject({
      where: { nextAttemptAt: { lte: expect.any(Date) } },
    });
    expect(body.data.systemAlerts).toEqual([
      {
        key: "notification-outbox",
        label: "事务通知死信或积压",
        count: 5,
        href: "/admin/notification-outbox",
        severity: "danger",
      },
    ]);
  });

  it("邮件同步异常进入系统告警", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "email:read";
    });
    prismaMock.emailAccount.count.mockResolvedValue(2);

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(body.data.systemAlerts).toEqual([
      {
        key: "email-sync",
        label: "邮件持续同步异常",
        count: 2,
        href: "/admin/email",
        severity: "warning",
      },
    ]);
    expect(prismaMock.accountDeletionRequest.count).not.toHaveBeenCalled();
    expect(prismaMock.emailAccount.count).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            isEnabled: true,
            lastSyncError: { not: null },
            OR: [{ syncFailureCount: { gte: 3 } }, { lastSyncErrorAt: { lte: expect.any(Date) } }],
          },
          {},
        ],
      },
    });
  });

  it("已忽略且计数未增长的告警不再返回，计数增长时恢复提醒", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "email:read";
    });
    prismaMock.emailAccount.count.mockResolvedValue(2);
    prismaMock.systemAlertDismissal.findMany.mockResolvedValue([
      { alertKey: "email-sync", count: 2 },
    ]);

    const first = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    expect((await first.json()).data.systemAlerts).toEqual([]);

    prismaMock.systemAlertDismissal.findMany.mockResolvedValue([
      { alertKey: "email-sync", count: 1 },
    ]);
    const second = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    expect((await second.json()).data.systemAlerts).toEqual([
      expect.objectContaining({ key: "email-sync", count: 2 }),
    ]);
  });

  it("全员忽略的告警对所有管理员隐藏，并分别统计个人/全员忽略数", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "email:read";
    });
    prismaMock.emailAccount.count.mockResolvedValue(2);
    prismaMock.systemAlertDismissal.findMany.mockResolvedValue([
      { adminId: "__global__", alertKey: "email-sync", count: 2, scope: "global" },
    ]);

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(body.data.systemAlerts).toEqual([]);
    expect(body.data.systemAlertsDismissed).toBe(1);
    expect(body.data.systemAlertsDismissedGlobal).toBe(1);
    expect(body.data.systemAlertsDismissedSelf).toBe(0);
  });

  it("注销告警需要 users:read 才能进入目标页，避免 403 深链", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "users:security:write";
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(body.data.accountDeletions).toBe(0);
    expect(body.data.systemAlerts).toEqual([]);
    expect(prismaMock.accountDeletionRequest.count).not.toHaveBeenCalled();
  });

  it("仅有 users:read 时保留侧栏计数但不展示安全告警", async () => {
    hasPermissionMock.mockImplementation((_admin: unknown, permission: string) => {
      return permission === "users:read";
    });

    const res = await GET(new NextRequest("http://localhost/api/admin/nav-counts"));
    const body = await res.json();

    expect(body.data.accountDeletions).toBe(2);
    expect(body.data.systemAlerts).toEqual([]);
    expect(prismaMock.accountDeletionRequest.count).toHaveBeenCalledTimes(1);
  });
});
