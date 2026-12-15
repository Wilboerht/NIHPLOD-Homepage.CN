import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, revokeMock, auditMock } = vi.hoisted(() => ({
  prismaMock: {
    $transaction: vi.fn(),
    $executeRaw: vi.fn().mockResolvedValue(0),
    admin: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
  },
  revokeMock: vi.fn(),
  auditMock: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));
vi.mock("@/lib/audit", () => ({
  createAuditLog: auditMock,
  createAuditLogStrict: auditMock,
  createAuditLogTx: (_tx: unknown, entry: unknown) => auditMock(entry),
}));
vi.mock("@/lib/subsites-admin-session", () => ({
  revokeSubsiteAdminSessionsSafe: revokeMock,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { executeApprovalPolicy, type ApprovalExecutorContext } from "../admin-approval-executors";

const TARGET_ID = "cjld2cjxh0000qzrmn831i7rn";
const REQUESTER_ID = "cjld2cjxh0000qzrmn831i7rp";

function context(overrides: Partial<ApprovalExecutorContext> = {}): ApprovalExecutorContext {
  return {
    approvalId: "approval-1",
    policyKey: "admin.status",
    payload: { adminId: TARGET_ID, status: "DISABLED" },
    targetId: TARGET_ID,
    targetLabel: "Target",
    targetSnapshot: { role: "ops", status: "ACTIVE" },
    reason: "离职",
    requester: { id: REQUESTER_ID, email: null, name: "Ops", role: "ops" },
    approver: { id: "owner-1", email: "owner@test.com", name: "Owner", role: "owner" },
    ...overrides,
  };
}

describe("executeApprovalPolicy admin.status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock)
    );
    prismaMock.admin.update.mockResolvedValue({});
    prismaMock.admin.count.mockResolvedValue(2);
    revokeMock.mockResolvedValue([]);
  });

  it("禁用管理员：递增 tokenVersion、撤销子站会话并写审计", async () => {
    prismaMock.admin.findUnique
      .mockResolvedValueOnce({
        id: TARGET_ID,
        email: "target@test.com",
        name: "Target",
        role: "ops",
        status: "ACTIVE",
        permissions: [],
      })
      .mockResolvedValueOnce({ role: "ops", status: "ACTIVE" });

    const result = await executeApprovalPolicy(context());

    expect(result.resultMeta).toMatchObject({
      adminId: TARGET_ID,
      previousStatus: "ACTIVE",
      newStatus: "DISABLED",
    });
    expect(prismaMock.admin.update).toHaveBeenCalledWith({
      where: { id: TARGET_ID },
      data: { status: "DISABLED", tokenVersion: { increment: 1 } },
    });
    expect(revokeMock).toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "update_admin", targetId: TARGET_ID })
    );
  });

  it("不能禁用最后一个 owner", async () => {
    prismaMock.admin.findUnique
      .mockResolvedValueOnce({
        id: TARGET_ID,
        email: "target@test.com",
        name: "Target",
        role: "owner",
        status: "ACTIVE",
        permissions: [],
      })
      .mockResolvedValueOnce({ role: "owner", status: "ACTIVE" });
    prismaMock.admin.count.mockResolvedValue(1);

    await expect(
      executeApprovalPolicy(
        context({
          targetSnapshot: { role: "owner", status: "ACTIVE" },
          payload: { adminId: TARGET_ID, status: "DISABLED" },
        })
      )
    ).rejects.toMatchObject({ code: "LAST_OWNER" });
    expect(prismaMock.admin.update).not.toHaveBeenCalled();
  });

  it("只有 2 名在职 owner 时允许禁用另一个 owner（保留 1 名）", async () => {
    prismaMock.admin.findUnique
      .mockResolvedValueOnce({
        id: TARGET_ID,
        email: "target@test.com",
        name: "Target",
        role: "owner",
        status: "ACTIVE",
        permissions: [],
      })
      .mockResolvedValueOnce({ role: "owner", status: "ACTIVE" });
    prismaMock.admin.count.mockResolvedValue(2);

    const result = await executeApprovalPolicy(
      context({
        targetSnapshot: { role: "owner", status: "ACTIVE" },
        payload: { adminId: TARGET_ID, status: "DISABLED" },
      })
    );

    expect(result.resultMeta).toMatchObject({
      adminId: TARGET_ID,
      previousStatus: "ACTIVE",
      newStatus: "DISABLED",
    });
    expect(prismaMock.admin.update).toHaveBeenCalled();
  });

  it("目标状态已变化时标记 STALE", async () => {
    prismaMock.admin.findUnique.mockResolvedValueOnce({
      id: TARGET_ID,
      email: "target@test.com",
      name: "Target",
      role: "ops",
      status: "DISABLED",
      permissions: [],
    });

    await expect(
      executeApprovalPolicy(context({ payload: { adminId: TARGET_ID, status: "DISABLED" } }))
    ).rejects.toMatchObject({ code: "STALE" });
  });
});
