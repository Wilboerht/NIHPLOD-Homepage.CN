import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  verifyAuthMock,
  rateLimitMock,
  csrfMock,
  hasPermissionMock,
  collectMock,
  dismissMock,
  restoreMock,
  restoreAllMock,
  auditMock,
} = vi.hoisted(() => ({
  verifyAuthMock: vi.fn(),
  rateLimitMock: vi.fn(),
  csrfMock: vi.fn(),
  hasPermissionMock: vi.fn(),
  collectMock: vi.fn(),
  dismissMock: vi.fn(),
  restoreMock: vi.fn(),
  restoreAllMock: vi.fn(),
  auditMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuthMock(...args),
  checkAdminRateLimit: (...args: unknown[]) => rateLimitMock(...args),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: (...args: unknown[]) => csrfMock(...args),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: (...args: unknown[]) => hasPermissionMock(...args),
}));
vi.mock("@/lib/system-alert-state", () => ({
  collectSystemAlertCounts: (...args: unknown[]) => collectMock(...args),
  dismissSystemAlerts: (...args: unknown[]) => dismissMock(...args),
  restoreSystemAlert: (...args: unknown[]) => restoreMock(...args),
  restoreAllSystemAlerts: (...args: unknown[]) => restoreAllMock(...args),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: (...args: unknown[]) => auditMock(...args) }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { DELETE, POST } from "../route";

const OWNER = {
  id: "owner-1",
  email: "owner@test.com",
  name: "Owner",
  role: "owner",
  jti: "jti-1",
};

function postRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/system-alerts/dismiss", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

function deleteRequest(alertKey: string) {
  return new NextRequest(
    `http://localhost/api/admin/system-alerts/dismiss?alertKey=${encodeURIComponent(alertKey)}`,
    { method: "DELETE" }
  );
}

describe("/api/admin/system-alerts/dismiss", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyAuthMock.mockResolvedValue(OWNER);
    rateLimitMock.mockResolvedValue(null);
    csrfMock.mockReturnValue(true);
    hasPermissionMock.mockReturnValue(true);
    collectMock.mockResolvedValue({ emailSyncFailures: 2 });
    dismissMock.mockResolvedValue(1);
    restoreMock.mockResolvedValue(true);
    restoreAllMock.mockResolvedValue(2);
    auditMock.mockResolvedValue(true);
  });

  it("POST 忽略单个告警并写审计", async () => {
    const res = await POST(postRequest({ alertKey: "email-sync" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.alertKeys).toEqual(["email-sync"]);
    expect(dismissMock).toHaveBeenCalledWith(
      "owner-1",
      [expect.objectContaining({ key: "email-sync", count: 2 })],
      "admin"
    );
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "system_alert_dismissed" })
    );
  });

  it("POST all 忽略全部当前告警", async () => {
    collectMock.mockResolvedValue({ emailSyncFailures: 2, cronFailures24h: 1 });
    dismissMock.mockImplementation(
      async (_adminId: string, alerts: readonly unknown[]) => alerts.length
    );

    const res = await POST(postRequest({ all: true }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.dismissed).toBe(2);
    expect(dismissMock).toHaveBeenCalledWith(
      "owner-1",
      [expect.objectContaining({ key: "cron" }), expect.objectContaining({ key: "email-sync" })],
      "admin"
    );
  });

  it("告警已恢复时返回 409", async () => {
    const res = await POST(postRequest({ alertKey: "cron" }));
    expect(res.status).toBe(409);
    expect(dismissMock).not.toHaveBeenCalled();
  });

  it("无告警权限时返回 403", async () => {
    hasPermissionMock.mockReturnValue(false);
    const res = await POST(postRequest({ alertKey: "email-sync" }));
    expect(res.status).toBe(403);
    expect(dismissMock).not.toHaveBeenCalled();
  });

  it("DELETE 恢复单条提醒", async () => {
    const res = await DELETE(deleteRequest("email-sync"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.restored).toBe(true);
    expect(restoreMock).toHaveBeenCalledWith("owner-1", "email-sync", "admin");
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "system_alert_restored" })
    );
  });

  it("DELETE all 恢复全部提醒", async () => {
    const res = await DELETE(
      new NextRequest("http://localhost/api/admin/system-alerts/dismiss?all=1", {
        method: "DELETE",
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ restored: 2, all: true, scope: "admin" });
    expect(restoreAllMock).toHaveBeenCalledWith("owner-1", "admin");
    expect(restoreMock).not.toHaveBeenCalled();
  });

  it("非 owner 不能全员忽略", async () => {
    verifyAuthMock.mockResolvedValue({ ...OWNER, role: "ops" });
    const res = await POST(postRequest({ alertKey: "email-sync", scope: "global" }));
    expect(res.status).toBe(403);
    expect(dismissMock).not.toHaveBeenCalled();
  });

  it("owner 可全员忽略并记录 scope", async () => {
    const res = await POST(postRequest({ alertKey: "email-sync", scope: "global" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.scope).toBe("global");
    expect(dismissMock).toHaveBeenCalledWith(
      "owner-1",
      [expect.objectContaining({ key: "email-sync", count: 2 })],
      "global"
    );
  });

  it("owner 可恢复全员提醒", async () => {
    const res = await DELETE(
      new NextRequest(
        "http://localhost/api/admin/system-alerts/dismiss?alertKey=email-sync&scope=global",
        { method: "DELETE" }
      )
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.scope).toBe("global");
    expect(restoreMock).toHaveBeenCalledWith("owner-1", "email-sync", "global");
  });
});
