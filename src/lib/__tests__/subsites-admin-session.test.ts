import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAdvisorRequest = vi.fn();
const mockBaActorRequest = vi.fn();
const mockFindFirst = vi.fn();
const mockFindMany = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateMany = vi.fn();
const mockDelete = vi.fn();
const mockNotifyDrop = vi.fn();

vi.mock("@/lib/advisor-internal", () => ({
  advisorRequest: (...args: unknown[]) => mockAdvisorRequest(...args),
}));
vi.mock("@/lib/ba-certificate-proxy", () => ({
  baActorRequest: (...args: unknown[]) => mockBaActorRequest(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    webhookDeliveryFailure: {
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      findMany: (...args: unknown[]) => mockFindMany(...args),
      create: (...args: unknown[]) => mockCreate(...args),
      update: (...args: unknown[]) => mockUpdate(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
      delete: (...args: unknown[]) => mockDelete(...args),
    },
  },
}));
vi.mock("@/lib/admin-alert", () => ({
  notifyWebhookFailureDrop: (...args: unknown[]) => mockNotifyDrop(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { warn: vi.fn(), error: vi.fn() },
}));

import {
  retryFailedSubsiteAdminSessionRevocations,
  revokeSubsiteAdminSessions,
} from "@/lib/subsites-admin-session";

const admin = {
  id: "admin-1",
  email: "admin@example.com",
  name: "Admin",
  role: "owner",
  permissionOverrides: [],
};

describe("subsite admin session revocation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ADVISOR_ADMIN_SSO_ENABLED", "true");
    vi.stubEnv("BA_ADMIN_SSO_ENABLED", "false");
    mockFindFirst.mockResolvedValue(null);
    mockUpdateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("请求失败会返回失败结果并写入补偿队列", async () => {
    mockAdvisorRequest.mockRejectedValue(new Error("network down"));

    const results = await revokeSubsiteAdminSessions(admin);

    expect(results).toEqual([
      expect.objectContaining({ target: "advisor", ok: false, code: "REVOCATION_REQUEST_FAILED" }),
    ]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "admin-1",
          clientId: "admin-subsite:advisor",
          payload: expect.objectContaining({ event: "admin_subsite_session_revoke" }),
        }),
      })
    );
  });

  it("主站管理员变更时以操作者身份撤销目标影子账号会话", async () => {
    vi.stubEnv("ADVISOR_ADMIN_SSO_ENABLED", "false");
    vi.stubEnv("BA_ADMIN_SSO_ENABLED", "true");
    mockBaActorRequest.mockResolvedValue({ ok: true, data: { revoked: true } });

    const actor = {
      id: "operator-1",
      email: "operator@example.com",
      name: "Operator",
      role: "owner",
      permissionOverrides: [],
    };
    const target = {
      id: "target-1",
      email: "target@example.com",
      name: "Target",
      role: "admin",
      permissionOverrides: ["ba:access"],
    };

    const results = await revokeSubsiteAdminSessions(target, {
      actor,
      reason: "admin_update",
    });

    expect(results).toEqual([{ target: "ba", ok: true }]);
    expect(mockBaActorRequest).toHaveBeenCalledWith(
      actor,
      "/api/internal/admin/session/revoke",
      expect.objectContaining({
        query: { externalAdminId: "target-1" },
        body: expect.objectContaining({
          reason: "admin_update",
          eventAt: expect.any(String),
        }),
      })
    );
  });

  it("测肤撤销携带原因与操作者", async () => {
    vi.stubEnv("ADVISOR_ADMIN_SSO_ENABLED", "true");
    vi.stubEnv("BA_ADMIN_SSO_ENABLED", "false");
    mockAdvisorRequest.mockResolvedValue({ ok: true });

    const actor = {
      id: "operator-1",
      email: "operator@example.com",
      name: "Operator",
      role: "owner",
      permissionOverrides: [],
    };
    const target = {
      id: "target-1",
      email: "target@example.com",
      name: "Target",
      role: "admin",
      permissionOverrides: ["ba:access"],
    };

    const results = await revokeSubsiteAdminSessions(target, {
      actor,
      reason: "admin_update",
    });

    expect(results).toEqual([{ target: "advisor", ok: true }]);
    expect(mockAdvisorRequest).toHaveBeenCalledWith(
      "/api/internal/admin/session/revoke",
      expect.objectContaining({
        query: { externalAdminId: "target-1" },
        body: expect.objectContaining({
          reason: "admin_update",
          operatorExternalAdminId: "operator-1",
          eventAt: expect.any(String),
        }),
      })
    );
  });

  it("可限制只撤销 BA 目标", async () => {
    vi.stubEnv("ADVISOR_ADMIN_SSO_ENABLED", "true");
    vi.stubEnv("BA_ADMIN_SSO_ENABLED", "true");
    mockBaActorRequest.mockResolvedValue({ ok: true, data: { revoked: true } });

    const results = await revokeSubsiteAdminSessions(admin, { targets: ["ba"] });

    expect(results).toEqual([{ target: "ba", ok: true }]);
    expect(mockAdvisorRequest).not.toHaveBeenCalled();
  });

  it("补偿任务原子认领并在成功后删除记录", async () => {
    const nextRetryAt = new Date(Date.now() - 1000);
    mockFindMany.mockResolvedValue([
      {
        id: "failure-1",
        userId: admin.id,
        clientId: "admin-subsite:advisor",
        payload: { event: "admin_subsite_session_revoke", target: "advisor", admin },
        attempts: 0,
        nextRetryAt,
      },
    ]);
    mockAdvisorRequest.mockResolvedValue({ ok: true });

    const result = await retryFailedSubsiteAdminSessionRevocations();

    expect(result).toEqual({ delivered: 1, failed: 0, dropped: 0 });
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "failure-1", nextRetryAt },
      data: { nextRetryAt: expect.any(Date) },
    });
    expect(mockDelete).toHaveBeenCalledWith({ where: { id: "failure-1" } });
  });

  it("重试耗尽时发送子站会话撤销死信告警", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "failure-dead",
        userId: admin.id,
        clientId: "admin-subsite:advisor",
        payload: { event: "admin_subsite_session_revoke", target: "advisor", admin },
        attempts: 7,
        nextRetryAt: new Date(Date.now() - 1000),
      },
    ]);
    mockAdvisorRequest.mockResolvedValue({ ok: false, code: "HTTP_500", message: "down" });

    const result = await retryFailedSubsiteAdminSessionRevocations();

    expect(result).toEqual({ delivered: 0, failed: 0, dropped: 1 });
    expect(mockNotifyDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "admin_subsite_session_revoke",
        clientId: "admin-subsite:advisor",
        userId: admin.id,
        attempts: 8,
      })
    );
  });
});
