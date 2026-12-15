/**
 * 管理员更新接口守卫测试
 * PUT /api/admin/admins
 *
 * 覆盖（P0 自锁与凭证安全）：
 * - 不能通过本接口修改自己的角色/密码（防自锁）
 * - 目标管理员不存在返回 404
 * - 不能降级最后一个 owner（409）
 * - 角色变更：撤销目标管理员全部会话 + 审计记录角色前后值
 * - 密码变更：撤销会话
 * - 仅改姓名：不撤销会话
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const subsiteSessionMocks = vi.hoisted(() => ({
  revokeSubsiteAdminSessionsSafe: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/subsites-admin-session", () => ({
  revokeSubsiteAdminSessionsSafe: subsiteSessionMocks.revokeSubsiteAdminSessionsSafe,
}));

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    admin: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn(),
    },
    adminEmailHistory: {
      create: vi.fn().mockResolvedValue({}),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    adminTotpRecovery: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    adminTotpRebind: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    adminStepUpGrant: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    adminSsoCode: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    loginAttempt: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
  };
  // 删除安全策略使用交互式事务 + advisory lock
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
  prisma.$executeRaw = vi.fn().mockResolvedValue([]);
  return { prisma, default: prisma };
});

vi.mock("@/lib/auth", () => ({
  withRole:
    (_roles: string[], handler: (...args: unknown[]) => unknown) =>
    (request: unknown, context: unknown) =>
      handler(request, context),
  withAuth: (handler: (...args: unknown[]) => unknown) => (request: unknown, context: unknown) =>
    handler(request, context),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));

vi.mock("@/lib/password", () => ({
  passwordSchema: z.string().min(8),
  hashPassword: vi.fn().mockResolvedValue("hashed-password"),
}));

vi.mock("@/lib/audit", () => {
  const finish = vi.fn().mockResolvedValue(true);
  return {
    createAuditLog: vi.fn().mockResolvedValue(true),
    beginAuditLog: vi.fn().mockResolvedValue("audit-1"),
    finishAuditLog: finish,
    finishAuditLogTx: (_tx: unknown, ...args: unknown[]) => finish(...args),
  };
});

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
}));

import { POST, PUT } from "../route";
import { prisma } from "@/lib/prisma";
import { finishAuditLog } from "@/lib/audit";

const OWNER = {
  id: "clx0000000000000000000001",
  email: "owner@test.com",
  name: "Owner",
  role: "owner",
};
const TARGET_ID = "clx0000000000000000000002";

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/admins", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

function createPostRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/admins", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

/** 被委派 admins:write 的非 owner（通过个人权限覆盖） */
const DELEGATED = {
  id: "clx0000000000000000000004",
  email: "delegated@test.com",
  name: "Delegated",
  role: "ops",
  permissionOverrides: ["admins:write"],
};

describe("owner 账号保护（委派管理员越权防护）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
    });
    (prisma.admin.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      permissions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it("委派管理员修改 owner 账号被拒", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
    });

    const res = await PUT(createRequest({ id: TARGET_ID, name: "改名" }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派管理员将成员提升为 owner 被拒", async () => {
    const res = await PUT(createRequest({ id: TARGET_ID, role: "owner" }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派管理员创建 owner 被拒", async () => {
    const res = await POST(
      createPostRequest({
        email: "new-owner@test.com",
        name: "NewOwner",
        password: "NewPassw0rd!",
        role: "owner",
      }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.create).not.toHaveBeenCalled();
  });

  it("委派管理员批量删除 owner 被拒", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "owner" },
    ]);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.updateMany).not.toHaveBeenCalled();
  });

  it("将最后一个 owner 降级为 ops 同样被拒（角色扩展后不再只拦 admin）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(1);

    const res = await PUT(createRequest({ id: TARGET_ID, role: "ops" }), OWNER as never);

    expect(res.status).toBe(409);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：不能创建超出自身权限范围的角色（ops 委派建 support）", async () => {
    const res = await POST(
      createPostRequest({
        email: "support@test.com",
        name: "Support",
        password: "NewPassw0rd!",
        role: "support",
      }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.create).not.toHaveBeenCalled();
  });

  it("委派边界：不能追加自身没有的权限（ops 委派授予 sso:read）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "ops",
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, permissions: ["sso:read"] }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：角色变更超出自身范围被拒（admin → support）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: [],
    });

    const res = await PUT(createRequest({ id: TARGET_ID, role: "support" }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：拒绝修改含超范围授权的管理员（避免改名冒充高权限账号）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "ops",
      permissions: ["sso:read"],
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, name: "Target2", permissions: ["sso:read"] }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：非 owner 修改权限被拒（角色/权限收归 owner）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "ops",
    });
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "ops",
      permissions: ["!products:write"],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, permissions: ["!products:write"] }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：移除目标的 !撤销条目（变相授权超出自身权限）被拒（回归）", async () => {
    // 目标 admin 角色的 users:sensitive:read 被 owner 以 !条目撤销；
    // ops 委派管理员自身没有 users:sensitive:read，提交空权限数组会清掉该撤销条目，
    // 等价于授予目标 users:sensitive:read——必须拦截
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: ["!users:sensitive:read"],
    });

    const res = await PUT(createRequest({ id: TARGET_ID, permissions: [] }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：撤销超出自身范围的权限（对更高权限账号削权）被拒（回归）", async () => {
    // ops 委派管理员自身没有 audit:read，不得给 admin 目标追加 !audit:read
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: [],
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, permissions: ["!audit:read"] }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派边界：非 owner 移除 !撤销条目（变相授权）同样被拒", async () => {
    // ops 自身拥有 gifts:read，允许其清除目标 admin 上的 !gifts:read 撤销
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: ["!gifts:read"],
    });
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      permissions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, permissions: [] }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("支持 CUID2 目标 ID（Prisma 新版 ID）", async () => {
    const cuid2 = "tz4a98xxat96iws9zmbrgj3a";
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: cuid2,
      role: "ops",
      permissions: [],
      status: "ACTIVE",
    });

    const res = await PUT(createRequest({ id: cuid2, name: "Cuid2" }), DELEGATED as never);

    expect(res.status).toBe(200);
  });

  it("委派管理员停用权限更高的管理员被拒", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: [],
      status: "ACTIVE",
    });

    const res = await PUT(createRequest({ id: TARGET_ID, status: "DISABLED" }), DELEGATED as never);

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派管理员停用同权限范围的管理员需要 owner 审批（回归）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "ops",
      permissions: [],
      status: "ACTIVE",
    });

    const res = await PUT(createRequest({ id: TARGET_ID, status: "DISABLED" }), DELEGATED as never);

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error?.code).toBe("APPROVAL_REQUIRED");
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("创建管理员时设置首次改密标记并在事务内写入成功审计", async () => {
    (prisma.admin.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.admin.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "new@example.com",
      name: "New",
      role: "ops",
      permissions: [],
      createdAt: new Date(),
    });

    const res = await POST(
      createPostRequest({
        email: " New@Example.com ",
        name: "New",
        password: "NewPassw0rd!",
        role: "ops",
      }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: "new@example.com",
          mustChangePassword: true,
        }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ email: "new@example.com", mustChangePassword: true }),
      TARGET_ID
    );
  });

  it("owner 批量删除其他 owner（3 名在职 owner 时允许）", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "owner" },
    ]);
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalled();
    expect(prisma.adminEmailHistory.create).toHaveBeenCalled();
  });

  it("只有 2 名在职 owner 时允许直接删除另一个 owner（保留 1 名）", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "owner", status: "ACTIVE" },
    ]);
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalled();
  });

  it("只剩 1 名在职 owner 时拒绝删除最后一个 owner", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "owner", status: "ACTIVE" },
    ]);
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(1);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      OWNER as never
    );

    expect(res.status).toBe(409);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派管理员删除权限更高的非 owner 管理员被拒（防二级提权）", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "admin", permissions: [] },
    ]);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.updateMany).not.toHaveBeenCalled();
  });

  it("委派管理员删除同权限范围的管理员需 owner 审批", async () => {
    (prisma.admin.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: TARGET_ID, role: "ops", permissions: [] },
    ]);

    const res = await POST(
      createPostRequest({ ids: [TARGET_ID], action: "delete" }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: { code: "APPROVAL_REQUIRED" },
    });
    expect(prisma.admin.updateMany).not.toHaveBeenCalled();
  });
});

describe("凭证类变更收归 owner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      permissions: [],
      email: "target@test.com",
      status: "ACTIVE",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    (prisma.admin.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it("委派管理员修改他人密码被拒", async () => {
    const res = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("委派管理员修改他人邮箱被拒", async () => {
    const res = await PUT(
      createRequest({ id: TARGET_ID, email: "hijack@test.com" }),
      DELEGATED as never
    );

    expect(res.status).toBe(403);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("owner 修改他人密码允许（并吊销会话、清除锁定、要求首次改密）", async () => {
    const res = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tokenVersion: { increment: 1 },
          mustChangePassword: true,
        }),
      })
    );
    expect(prisma.loginAttempt.deleteMany).toHaveBeenCalledWith({
      where: { identifier: expect.any(String), type: "admin", success: false },
    });
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ clearedLoginAttempts: 0 }),
      TARGET_ID
    );
  });

  it("目标 owner 未启用 TOTP 时拒绝修改其密码或邮箱", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
      totpEnabled: false,
      totpSecret: null,
      totpResetRequired: false,
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);

    for (const body of [
      { id: TARGET_ID, password: "NewPassw0rd!" },
      { id: TARGET_ID, email: "owner2-new@test.com" },
    ]) {
      const res = await PUT(createRequest(body), OWNER as never);
      const data = await res.json();
      expect(res.status).toBe(409);
      expect(data.error.code).toBe("TARGET_TOTP_REQUIRED");
    }
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("不足 3 名 owner 时允许重置未启用 TOTP 的其他 owner 密码", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
      totpEnabled: false,
      totpSecret: null,
      totpResetRequired: false,
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      name: "Owner 2",
      role: "owner",
      permissions: [],
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tokenVersion: { increment: 1 },
          mustChangePassword: true,
        }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ ownerCredentialRecoveryMode: "two_owner_direct" }),
      TARGET_ID
    );
  });

  it("目标 owner 已启用 TOTP 时允许其他 owner 修改其密码和邮箱", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
      totpEnabled: true,
      totpSecret: "encrypted-secret",
      totpResetRequired: false,
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2-new@test.com",
      name: "Owner 2",
      role: "owner",
      permissions: [],
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const passwordRes = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      OWNER as never
    );
    expect(passwordRes.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tokenVersion: { increment: 1 },
          mustChangePassword: true,
        }),
      })
    );

    const emailRes = await PUT(
      createRequest({ id: TARGET_ID, email: "owner2-new@test.com" }),
      OWNER as never
    );
    expect(emailRes.status).toBe(200);
    expect(prisma.adminEmailHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ adminId: TARGET_ID, email: "owner2@test.com" }),
      })
    );
  });

  it("目标 owner 处于 TOTP 待重置状态时仍允许重置密码（登录仍需恢复码）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
      totpEnabled: false,
      totpSecret: null,
      totpResetRequired: true,
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      name: "Owner 2",
      role: "owner",
      permissions: [],
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalled();
  });

  it("owner 仍可修改其他 owner 的姓名（非凭证变更）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      role: "owner",
      status: "ACTIVE",
      permissions: [],
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "owner2@test.com",
      name: "Owner 2",
      role: "owner",
      permissions: [],
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, name: "Owner 2" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalled();
  });
});

describe("PUT /api/admin/admins（自锁与凭证安全）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "admin",
      email: "target@test.com",
      status: "ACTIVE",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    (prisma.admin.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it("禁止修改自己的角色（防最后 owner 自降级）", async () => {
    const res = await PUT(createRequest({ id: OWNER.id, role: "admin" }), OWNER as never);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error.code).toBe("SELF_ROLE_PASSWORD_FORBIDDEN");
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("禁止通过本接口修改自己的密码", async () => {
    const res = await PUT(
      createRequest({ id: OWNER.id, password: "NewPassw0rd!" }),
      OWNER as never
    );

    expect(res.status).toBe(400);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("禁止通过本接口修改自己的权限（防自锁）", async () => {
    const res = await PUT(
      createRequest({ id: OWNER.id, permissions: ["users:read"] }),
      OWNER as never
    );

    expect(res.status).toBe(400);
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("角色改为 ops 成功：撤会话 + 审计记录新角色", async () => {
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "ops",
      permissions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, role: "ops" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ roleBefore: "admin", roleAfter: "ops" }),
      TARGET_ID
    );
    expect(subsiteSessionMocks.revokeSubsiteAdminSessionsSafe).toHaveBeenCalledWith(
      expect.objectContaining({ id: TARGET_ID, role: "ops" }),
      "AdminAdmins:update",
      expect.objectContaining({
        reason: "admin_update",
        actor: expect.objectContaining({ id: OWNER.id }),
      })
    );
  });

  it("权限覆盖变更：写入 permissions 并审计 permissionsChanged", async () => {
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      permissions: ["spent:review", "!products:write"],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(
      createRequest({
        id: TARGET_ID,
        permissions: ["spent:review", "not:exist", "!products:write"],
      }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          permissions: ["spent:review", "!products:write"],
        }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({
        permissionsChanged: true,
        permissionOverrides: ["spent:review", "!products:write"],
      }),
      TARGET_ID
    );
    expect(subsiteSessionMocks.revokeSubsiteAdminSessionsSafe).toHaveBeenCalledWith(
      expect.objectContaining({
        id: TARGET_ID,
        permissionOverrides: ["spent:review", "!products:write"],
      }),
      "AdminAdmins:update",
      expect.objectContaining({
        reason: "admin_update",
        actor: expect.objectContaining({ id: OWNER.id }),
      })
    );
  });

  it("目标管理员不存在返回 404", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const res = await PUT(
      createRequest({ id: "clx0000000000000000000003", name: "X" }),
      OWNER as never
    );

    expect(res.status).toBe(404);
  });

  it("降级最后一个 owner 返回 409 且不更新", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
      status: "ACTIVE",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(1);

    const res = await PUT(createRequest({ id: TARGET_ID, role: "admin" }), OWNER as never);
    const data = await res.json();

    expect(res.status).toBe(409);
    expect(data.error.code).toBe("LAST_OWNER");
    expect(prisma.admin.update).not.toHaveBeenCalled();
  });

  it("只有 2 名在职 owner 时允许降级另一个 owner（保留 1 名）", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
      status: "ACTIVE",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(2);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      permissions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, role: "admin" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      })
    );
  });

  it("已禁用 owner 的普通角色整理不受 3 owner 阈值误拦", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
      status: "DISABLED",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(1);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      status: "DISABLED",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, role: "admin" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalled();
  });

  it("降级非最后 owner：撤会话 + 审计含角色前后值", async () => {
    (prisma.admin.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      role: "owner",
      status: "ACTIVE",
    });
    (prisma.admin.count as ReturnType<typeof vi.fn>).mockResolvedValue(3);
    (prisma.admin.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "admin",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await PUT(createRequest({ id: TARGET_ID, role: "admin" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({
        roleBefore: "owner",
        roleAfter: "admin",
        tokensRevoked: true,
      }),
      TARGET_ID
    );
    expect(subsiteSessionMocks.revokeSubsiteAdminSessionsSafe).toHaveBeenCalledWith(
      expect.objectContaining({ id: TARGET_ID, role: "admin" }),
      "AdminAdmins:update",
      expect.objectContaining({
        reason: "admin_update",
        actor: expect.objectContaining({ id: OWNER.id }),
      })
    );
  });

  it("改密码：撤销会话并记录 passwordChanged", async () => {
    const res = await PUT(
      createRequest({ id: TARGET_ID, password: "NewPassw0rd!" }),
      OWNER as never
    );

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ passwordChanged: true, tokensRevoked: true }),
      TARGET_ID
    );
    expect(subsiteSessionMocks.revokeSubsiteAdminSessionsSafe).toHaveBeenCalledWith(
      expect.objectContaining({ id: TARGET_ID }),
      "AdminAdmins:update",
      expect.objectContaining({
        reason: "admin_update",
        actor: expect.objectContaining({ id: OWNER.id }),
      })
    );
  });

  it("仅改姓名：不撤销会话", async () => {
    const res = await PUT(createRequest({ id: TARGET_ID, name: "新名字" }), OWNER as never);

    expect(res.status).toBe(200);
    expect(prisma.admin.update).toHaveBeenCalledWith(
      expect.not.objectContaining({
        data: expect.objectContaining({ tokenVersion: expect.anything() }),
      })
    );
    expect(finishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "SUCCESS",
      expect.objectContaining({ tokensRevoked: false, passwordChanged: false }),
      TARGET_ID
    );
    expect(subsiteSessionMocks.revokeSubsiteAdminSessionsSafe).not.toHaveBeenCalled();
  });
});
