import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, verifyAuthMock, rateLimitMock, hasPermissionMock, auditMock } = vi.hoisted(
  () => ({
    prismaMock: {
      systemAlertEvent: { findMany: vi.fn() },
    },
    verifyAuthMock: vi.fn(),
    rateLimitMock: vi.fn(),
    hasPermissionMock: vi.fn(),
    auditMock: vi.fn(),
  })
);

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuthMock(...args),
  checkAdminRateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: (...args: unknown[]) => hasPermissionMock(...args),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: (...args: unknown[]) => auditMock(...args),
  createAuditLogStrict: (...args: unknown[]) => auditMock(...args),
}));
vi.mock("@/lib/admin-totp", () => ({ requireAdminStepUp: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { GET } from "../route";

const ADMIN = {
  id: "admin-1",
  email: "owner@test.com",
  name: "Owner",
  role: "owner",
  jti: "jti-1",
};

function request(query = "") {
  return new NextRequest(`http://localhost/api/admin/alerts/events/export${query}`);
}

describe("GET /api/admin/alerts/events/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthMock.mockResolvedValue(ADMIN);
    rateLimitMock.mockResolvedValue(null);
    hasPermissionMock.mockReturnValue(true);
    auditMock.mockResolvedValue(true);
    prismaMock.systemAlertEvent.findMany.mockResolvedValue([
      {
        id: "event-1",
        alertKey: "cron",
        transition: "ACTIVATED",
        count: 3,
        previousCount: 0,
        occurredAt: new Date("2026-12-10T00:00:00.000Z"),
      },
      {
        id: "event-2",
        alertKey: "webhooks",
        transition: "RESOLVED",
        count: 0,
        previousCount: 2,
        occurredAt: new Date("2026-12-09T23:00:00.000Z"),
      },
    ]);
  });

  it("缺少 audit:read 返回 403", async () => {
    hasPermissionMock.mockReturnValue(false);
    const res = await GET(request());
    expect(res.status).toBe(403);
    expect(prismaMock.systemAlertEvent.findMany).not.toHaveBeenCalled();
  });

  it("导出 CSV 并写审计", async () => {
    const res = await GET(request("?alertKey=cron&transition=ACTIVATED"));
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(".csv");
    expect(text).toContain("事件ID,告警类型,告警名称,变更类型");
    expect(text).toContain("定时任务失败次数");
    expect(text).toContain("触发");
    expect(text).toContain("恢复");
    expect(prismaMock.systemAlertEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { alertKey: "cron", transition: "ACTIVATED" },
      })
    );
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "system_alert_export" })
    );
  });

  it("超过上限时截断并标记响应头", async () => {
    process.env.ADMIN_SYSTEM_ALERT_EXPORT_MAX_ROWS = "1";
    try {
      const res = await GET(request());
      expect(res.headers.get("x-export-truncated")).toBe("1");
      const text = await res.text();
      expect(text).toContain("event-1");
      expect(text).not.toContain("event-2");
    } finally {
      delete process.env.ADMIN_SYSTEM_ALERT_EXPORT_MAX_ROWS;
    }
  });
});
