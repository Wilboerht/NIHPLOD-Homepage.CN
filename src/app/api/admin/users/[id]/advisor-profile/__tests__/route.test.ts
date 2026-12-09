import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  profileFindUnique: vi.fn(),
  consentFindUnique: vi.fn(),
  auditFindFirst: vi.fn(),
  auditCreate: vi.fn(),
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    advisorProfile: { findUnique: mocks.profileFindUnique },
    advisorAiConsent: { findUnique: mocks.consentFindUnique },
    auditLog: { findFirst: mocks.auditFindFirst },
  },
}));
vi.mock("@/lib/auth", () => ({
  verifyAuth: mocks.verifyAuth,
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: mocks.hasPermission,
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: mocks.stepUp,
}));
vi.mock("@/lib/audit", () => ({
  createAuditLogStrict: mocks.auditCreate,
}));
vi.mock("@/lib/advisor-consent", () => ({
  ADVISOR_AI_CONSENT_VERSION: "2026-12-09",
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET } from "../route";

const USER_ID = "clx0000000000000000000001";

function request() {
  return new NextRequest(`https://nihplod.cn/api/admin/users/${USER_ID}/advisor-profile`);
}

function context() {
  return { params: Promise.resolve({ id: USER_ID }) };
}

function profile() {
  return {
    id: "profile-1",
    userId: USER_ID,
    data: {
      肤质: "干皮",
      过敏史: "香精",
      当前阶段: "进阶期（阶段2/3）",
    },
    version: 3,
    lastReportId: "report-12345678",
    lastPlan: "早晚温和清洁，注意保湿。",
    stageStartedAt: new Date("2026-12-01T00:00:00.000Z"),
    followUpAt: new Date("2026-12-29T00:00:00.000Z"),
    updatedAt: new Date("2026-12-09T10:00:00.000Z"),
  };
}

describe("GET /api/admin/users/[id]/advisor-profile", () => {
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
    mocks.stepUp.mockResolvedValue(null);
    mocks.userFindUnique.mockResolvedValue({ id: USER_ID, status: "ACTIVE" });
    mocks.profileFindUnique.mockResolvedValue(profile());
    mocks.consentFindUnique.mockResolvedValue({
      version: "2026-12-09",
      grantedAt: new Date("2026-12-09T10:00:00.000Z"),
    });
    mocks.auditFindFirst.mockResolvedValue(null);
    mocks.auditCreate.mockResolvedValue(undefined);
  });

  it("returns the profile and writes a strict audit record", async () => {
    const response = await GET(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.profile).toMatchObject({ 肤质: "干皮", 过敏史: "香精" });
    expect(body.data.lastReportId).toBe("report-12345678");
    expect(body.data.consent).toMatchObject({ granted: true, version: "2026-12-09" });
    expect(mocks.auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "advisor_profile_view",
        targetType: "user",
        targetId: USER_ID,
        detail: expect.objectContaining({
          source: "user-detail",
          fields: expect.arrayContaining(["肤质", "过敏史", "当前阶段"]),
        }),
      })
    );
  });

  it("does not repeat the audit within five minutes", async () => {
    mocks.auditFindFirst.mockResolvedValue({ id: "audit-recent" });

    const response = await GET(request(), context());

    expect(response.status).toBe(200);
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("returns an empty profile for a user without advisor data", async () => {
    mocks.profileFindUnique.mockResolvedValue(null);
    mocks.consentFindUnique.mockResolvedValue(null);

    const response = await GET(request(), context());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.profile).toEqual({});
    expect(body.data.consent).toEqual({ granted: false, version: null, grantedAt: null });
  });

  it("returns 403 without profile permission", async () => {
    mocks.hasPermission.mockReturnValue(false);

    const response = await GET(request(), context());

    expect(response.status).toBe(403);
    expect(mocks.profileFindUnique).not.toHaveBeenCalled();
  });

  it("returns the step-up response when required", async () => {
    const stepUpResponse = NextResponse.json(
      { success: false, error: { code: "TOTP_REQUIRED" } },
      { status: 403 }
    );
    mocks.stepUp.mockResolvedValue(stepUpResponse);

    const response = await GET(request(), context());

    expect(response).toBe(stepUpResponse);
    expect(mocks.userFindUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the user does not exist", async () => {
    mocks.userFindUnique.mockResolvedValue(null);

    const response = await GET(request(), context());

    expect(response.status).toBe(404);
  });

  it("fails closed when audit is unavailable", async () => {
    mocks.auditCreate.mockRejectedValue(new Error("audit db down"));

    const response = await GET(request(), context());

    expect(response.status).toBe(503);
  });
});
