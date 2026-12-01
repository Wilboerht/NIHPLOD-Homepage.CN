import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAdvisorRequest = vi.fn();
const mockBaActorRequest = vi.fn();
const mockFindFirst = vi.fn();
const mockFindMany = vi.fn();
const mockCreate = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateMany = vi.fn();
const mockDelete = vi.fn();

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
});
