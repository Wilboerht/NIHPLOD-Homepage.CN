import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock } = vi.hoisted(() => {
  const client = {
    wecomRouteOverride: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      deleteMany: vi.fn(),
      create: vi.fn(),
    },
    notificationOutbox: {
      findMany: vi.fn(),
      groupBy: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  return { prismaMock: client };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn(),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
  requireFreshAdminTotp: vi.fn().mockResolvedValue(null),
}));
const auditMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/audit", () => ({
  createAuditLogTx: auditMock,
  createAuditLog: vi.fn().mockResolvedValue(true),
}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  unstable_cache: (fn: () => unknown) => fn,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { verifyAuth } from "@/lib/auth";
import { requireFreshAdminTotp } from "@/lib/admin-totp";
import { GET, PATCH } from "../route";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const OPS = { id: "admin-2", email: "ops@test.com", name: "Ops", role: "ops" };

function request(method: "GET" | "PATCH", body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/notification-routing", {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    headers: { "content-type": "application/json" },
  } as never);
}

describe("notification routing admin API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    vi.mocked(requireFreshAdminTotp).mockResolvedValue(null);
    vi.stubEnv("WECOM_BOT_WEBHOOK", "https://example.invalid/main");
    vi.stubEnv("WECOM_OPS_WEBHOOK", "https://example.invalid/ops");
    vi.stubEnv("WECOM_JOBS_WEBHOOK", "");
    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([]);
    prismaMock.wecomRouteOverride.findUnique.mockResolvedValue(null);
    prismaMock.wecomRouteOverride.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.wecomRouteOverride.create.mockImplementation(async ({ data }) => ({
      id: "route-1",
      ...data,
    }));
    prismaMock.notificationOutbox.findMany.mockResolvedValue([]);
    prismaMock.notificationOutbox.groupBy.mockResolvedValue([]);
    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) =>
      fn(prismaMock)
    );
    auditMock.mockResolvedValue(undefined);
  });

  it("GET 返回矩阵与目标配置，不泄露 webhook", async () => {
    const response = await GET(request("GET"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.events.some((event: { key: string }) => event.key === "contact.message")).toBe(
      true
    );
    expect(body.data.targets.map((target: { id: string }) => target.id)).toContain("alerts");
    expect(JSON.stringify(body)).not.toContain("example.invalid");
  });

  it("非 owner 修改综合群路由返回 403", async () => {
    vi.mocked(verifyAuth).mockResolvedValue(OPS as never);
    const response = await PATCH(
      request("PATCH", {
        eventKey: "contact.message",
        target: "main",
        enabled: false,
      })
    );
    expect(response.status).toBe(403);
  });

  it("系统告警不允许投递到综合管理群", async () => {
    const response = await PATCH(
      request("PATCH", {
        eventKey: "cron.failure",
        target: "main",
        enabled: false,
        reason: "maintenance",
        totpCode: "123456",
      })
    );
    expect(response.status).toBe(400);
  });

  it("critical main 永久关闭返回 400", async () => {
    const response = await PATCH(
      request("PATCH", {
        eventKey: "approval.requested",
        target: "main",
        enabled: false,
        reason: "maintenance",
        totpCode: "123456",
      })
    );
    expect(response.status).toBe(400);
  });

  it("critical main 临时静音写覆盖与审计", async () => {
    const mutedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const response = await PATCH(
      request("PATCH", {
        eventKey: "approval.requested",
        target: "main",
        enabled: false,
        mutedUntil,
        reason: "维护窗口",
        totpCode: "123456",
      })
    );

    expect(response.status).toBe(200);
    expect(requireFreshAdminTotp).toHaveBeenCalledWith("admin-1", "123456");
    expect(prismaMock.wecomRouteOverride.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventKey: "approval.requested",
          target: "main",
          enabled: false,
        }),
      })
    );
    expect(auditMock).toHaveBeenCalledWith(
      prismaMock,
      expect.objectContaining({ action: "wecom_route_update" })
    );
  });

  it("普通 ops 路由允许 notifications:write + step-up", async () => {
    const response = await PATCH(
      request("PATCH", {
        eventKey: "contact.message",
        target: "ops",
        enabled: false,
      })
    );
    expect(response.status).toBe(200);
    expect(prismaMock.wecomRouteOverride.create).toHaveBeenCalled();
  });
});
