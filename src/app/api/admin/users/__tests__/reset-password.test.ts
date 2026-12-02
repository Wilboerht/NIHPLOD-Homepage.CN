/**
 * 管理端重置用户密码路由测试
 * POST /api/admin/users/[id]/reset-password
 *
 * 覆盖：
 * - 未授权 401 / 非 owner 403
 * - TOTP 二次验证（失败拦截、totpCode 透传）
 * - 用户不存在 404
 * - 成功：生成符合密码策略的临时密码、强制下线全部会话、写审计 user_password_reset、
 *   向用户手机号发送安全提醒短信（fail-soft）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    user: { findUnique: vi.fn() },
    refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    oAuthSession: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
  return { prisma, default: prisma };
});

vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn(),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));

vi.mock("@/lib/audit", () => ({
  beginAuditLog: vi.fn().mockResolvedValue("audit-1"),
  finishAuditLog: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

vi.mock("@/lib/validation", () => ({
  validateCUID: vi.fn().mockReturnValue(true),
  invalidIdResponse: () =>
    NextResponse.json({ success: false, error: { code: "INVALID_ID" } }, { status: 400 }),
}));

vi.mock("@/lib/password-policy", () => ({
  updateUserPassword: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/token-blacklist", () => ({
  blacklistUserTokens: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/backchannel-logout", () => ({
  sendBackchannelLogout: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/security-notify", () => ({
  enqueueSecuritySmsNotification: vi.fn().mockResolvedValue("outbox-1"),
}));

import { POST } from "../[id]/reset-password/route";
import { verifyAuth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { updateUserPassword } from "@/lib/password-policy";
import { blacklistUserTokens } from "@/lib/token-blacklist";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { enqueueSecuritySmsNotification } from "@/lib/security-notify";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const ADMIN = { ...OWNER, role: "admin" };

function createRequest(body?: unknown) {
  return new NextRequest("http://localhost/api/admin/users/user-1/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  } as never);
}

const context = { params: Promise.resolve({ id: "user-1" }) };

describe("POST /api/admin/users/[id]/reset-password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "user-1",
      phone: "13800000000",
      status: "ACTIVE",
    });
    vi.mocked(updateUserPassword).mockResolvedValue({ success: true });
  });

  it("未登录返回 401", async () => {
    vi.mocked(verifyAuth).mockResolvedValue(null);
    const res = await POST(createRequest(), context);
    expect(res.status).toBe(401);
  });

  it("非 owner 返回 403", async () => {
    vi.mocked(verifyAuth).mockResolvedValue(ADMIN as never);
    const res = await POST(createRequest(), context);
    expect(res.status).toBe(403);
    expect(updateUserPassword).not.toHaveBeenCalled();
  });

  it("用户不存在返回 404", async () => {
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const res = await POST(createRequest(), context);
    expect(res.status).toBe(404);
  });

  it("成功重置：临时密码符合策略、会话被撤销并写审计", async () => {
    const res = await POST(createRequest(), context);
    const data = await res.json();

    expect(res.status).toBe(200);
    const temp = data.data.tempPassword as string;
    expect(temp).toHaveLength(16);
    expect(/[A-Z]/.test(temp)).toBe(true);
    expect(/[a-z]/.test(temp)).toBe(true);
    expect(/[0-9]/.test(temp)).toBe(true);

    expect(updateUserPassword).toHaveBeenCalledWith(
      "user-1",
      temp,
      expect.objectContaining({ skipHistoryCheck: true, temporary: true })
    );
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", revokedAt: null } })
    );
    // 不再写 user 级黑名单：passwordChangedAt 失效旧 token，避免新登录也被拦 8h
    expect(blacklistUserTokens).not.toHaveBeenCalled();
    expect(beginAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user_password_reset",
        targetType: "user",
        targetId: "user-1",
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ revokedOAuthSessions: expect.any(Number) })
    );
  });

  it("二次验证失败时直接返回 TOTP 错误响应，不执行重置", async () => {
    vi.mocked(requireAdminStepUp).mockResolvedValueOnce(
      NextResponse.json(
        { success: false, error: { code: "TOTP_REQUIRED", message: "请输入二次验证码" } },
        { status: 400 }
      )
    );
    const res = await POST(createRequest({ totpCode: "123456" }), context);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("TOTP_REQUIRED");
    expect(updateUserPassword).not.toHaveBeenCalled();
  });

  it("权限校验通过后调用 step-up 二次验证", async () => {
    const res = await POST(createRequest({ totpCode: "654321" }), context);
    expect(res.status).toBe(200);
    expect(requireAdminStepUp).toHaveBeenCalledWith(expect.anything(), expect.anything());
  });

  it("重置成功后向被重置用户手机号入队安全提醒短信（Outbox）", async () => {
    const res = await POST(createRequest(), context);
    expect(res.status).toBe(200);
    expect(enqueueSecuritySmsNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "admin_password_reset",
        phone: "13800000000",
        userId: "user-1",
      })
    );
  });

  it("安全提醒短信入队失败不影响重置结果", async () => {
    vi.mocked(enqueueSecuritySmsNotification).mockRejectedValueOnce(new Error("sms down"));
    const res = await POST(createRequest(), context);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
  });
});
