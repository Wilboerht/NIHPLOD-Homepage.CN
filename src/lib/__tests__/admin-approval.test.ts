import { createHash } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stableStringify } from "@/lib/audit-chain";

const { prismaMock, createAuditLogMock, notifyOperationalMock, executeApprovalPolicyMock } =
  vi.hoisted(() => ({
    prismaMock: {
      $transaction: vi.fn(),
      $executeRaw: vi.fn().mockResolvedValue(0),
      user: { findUnique: vi.fn() },
      admin: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
      pointRedemption: { findUnique: vi.fn() },
      spentAdjustmentApplication: { findUnique: vi.fn() },
      adminApprovalRequest: {
        create: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        groupBy: vi.fn(),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
      },
    },
    createAuditLogMock: vi.fn().mockResolvedValue(true),
    notifyOperationalMock: vi.fn(),
    executeApprovalPolicyMock: vi.fn(),
  }));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock, default: prismaMock }));
vi.mock("@/lib/admin-approval-executors", () => ({
  executeApprovalPolicy: executeApprovalPolicyMock,
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: createAuditLogMock,
  createAuditLogStrict: createAuditLogMock,
  createAuditLogTx: createAuditLogMock,
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyOperationalEvent: notifyOperationalMock,
  notifyWithCooldown: notifyOperationalMock,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));
vi.mock("@/lib/admin-totp", () => ({
  requireFreshAdminTotp: vi.fn().mockResolvedValue(null),
}));

import {
  approvalSummary,
  approveApprovalRequest,
  cleanupAdminApprovals,
  createApprovalRequest,
  expirePendingApprovals,
  reconcileStaleApprovedApprovals,
  retryApprovalRequest,
} from "@/lib/admin-approval";
import { AdminApprovalError } from "@/lib/admin-approval-errors";

beforeEach(() => {
  prismaMock.$transaction.mockImplementation(
    async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock)
  );
  // 执行前会重新校验审批人仍是有效 owner
  prismaMock.admin.findFirst.mockResolvedValue({ id: "owner-1" });
  prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 1 });
});

const OPS = {
  id: "admin-1",
  email: "ops@test.com",
  name: "Ops",
  role: "ops" as const,
  permissionOverrides: ["approvals:request"],
};

const OWNER = {
  id: "owner-1",
  email: "owner@test.com",
  name: "Owner",
  role: "owner" as const,
  permissionOverrides: [],
};

function makeRequest(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  const payload = (overrides.payload as Record<string, unknown> | undefined) ?? {
    userId: "cjld2cjxh0000qzrmn831i7rn",
    amount: 1000,
    note: "test",
  };
  const payloadHash = createHash("sha256").update(stableStringify(payload)).digest("hex");
  return {
    id: "approval-1",
    policyKey: "points.adjust",
    action: "user_points_adjust",
    executionMode: "AUTO" as const,
    targetType: "user",
    targetId: "cjld2cjxh0000qzrmn831i7rn",
    targetLabel: "Test",
    targetSnapshot: { status: "ACTIVE" },
    payload,
    payloadHash,
    reason: "test reason",
    requesterId: OPS.id,
    requesterEmail: OPS.email,
    requesterName: OPS.name,
    requesterRole: OPS.role,
    status: "PENDING" as const,
    approverId: null,
    approverEmail: null,
    approverName: null,
    approvedAt: null,
    approvalTotpVerifiedAt: null,
    decisionNote: null,
    executionResult: null,
    executedAt: null,
    error: null,
    leaseToken: null,
    heartbeatAt: null,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("createApprovalRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      id: "cjld2cjxh0000qzrmn831i7rn",
      nickname: "Test",
      phone: "13800138000",
      status: "ACTIVE",
    });
    prismaMock.adminApprovalRequest.create.mockResolvedValue(makeRequest());
    prismaMock.adminApprovalRequest.findFirst.mockResolvedValue(null);
  });

  it("owner 不能发起审批，应直接执行", async () => {
    await expect(
      createApprovalRequest({
        admin: { ...OPS, role: "owner" },
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "OWNER_DIRECT_EXECUTION" });
  });

  it("无 approvals:request 权限时拒绝", async () => {
    await expect(
      createApprovalRequest({
        admin: { ...OPS, permissionOverrides: ["!approvals:request"] },
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("未达到阈值时拒绝发起审批", async () => {
    await expect(
      createApprovalRequest({
        admin: OPS,
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 999, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "APPROVAL_NOT_REQUIRED" });
  });

  it("相同待审批申请已存在时拒绝重复创建", async () => {
    prismaMock.adminApprovalRequest.findFirst.mockResolvedValue({ id: "dup" });
    await expect(
      createApprovalRequest({
        admin: OPS,
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "DUPLICATE_REQUEST" });
  });

  it("达到阈值时创建申请并写审计", async () => {
    const result = await createApprovalRequest({
      admin: OPS,
      policyKey: "points.adjust",
      payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
      reason: "test reason",
    });

    expect(result.id).toBe("approval-1");
    // 一次 payloadHash 锁 + 一次「目标 + 金额」锁
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(2);
    expect(prismaMock.adminApprovalRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          policyKey: "points.adjust",
          action: "user_points_adjust",
          executionMode: "AUTO",
          targetType: "user",
          targetId: "cjld2cjxh0000qzrmn831i7rn",
          requesterId: OPS.id,
          reason: "test reason",
        }),
      })
    );
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "admin_approval_requested" })
    );
    expect(notifyOperationalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "approval:approval-1:created",
        type: "admin",
        title: "新的 Owner 审批申请",
      })
    );
    const notification = notifyOperationalMock.mock.calls.at(-1)?.[0] as {
      lines: string[];
    };
    const content = notification.lines.join("\n");
    expect(content).toContain("审批单：approval-1");
    expect(content).toContain("调整分值：+1000");
    expect(content).toContain("/admin/approvals?approval=approval-1");
  });

  it("同用户同金额但备注不同（payloadHash 不同）时仍拒绝重复申请", async () => {
    prismaMock.adminApprovalRequest.findMany.mockResolvedValue([
      { payload: { amount: 1000, note: "另一条备注" }, status: "PENDING" },
    ]);

    await expect(
      createApprovalRequest({
        admin: OPS,
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "DUPLICATE_REQUEST" });
  });

  it("不支持的策略拒绝", async () => {
    await expect(
      createApprovalRequest({
        admin: OPS,
        policyKey: "unknown",
        payload: {},
        reason: "test reason",
      })
    ).rejects.toBeInstanceOf(AdminApprovalError);
  });

  it("待审批数量超过上限时拒绝，避免刷单/刷通知", async () => {
    prismaMock.adminApprovalRequest.count.mockResolvedValue(20);
    await expect(
      createApprovalRequest({
        admin: OPS,
        policyKey: "points.adjust",
        payload: { userId: "cjld2cjxh0000qzrmn831i7rn", amount: 1000, note: "test" },
        reason: "test reason",
      })
    ).rejects.toMatchObject({ code: "TOO_MANY_PENDING" });
    expect(prismaMock.adminApprovalRequest.create).not.toHaveBeenCalled();
  });
});

describe("retryApprovalRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adminApprovalRequest.findUnique.mockReset();
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.admin.findFirst.mockResolvedValue({ id: "owner-1" });
    executeApprovalPolicyMock.mockResolvedValue({ resultMeta: {} });
  });

  it("owner 可以用 fresh TOTP 重试 AUTO 执行失败", async () => {
    const failed = makeRequest({
      status: "EXECUTION_FAILED",
      approverId: "owner-2",
      approverEmail: "owner2@test.com",
      approverName: "Owner 2",
      approvedAt: new Date(),
      error: "transient error",
    });
    const executed = { ...failed, status: "EXECUTED", error: null };
    prismaMock.adminApprovalRequest.findUnique
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(executed);
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 1 });

    const result = await retryApprovalRequest({
      admin: OWNER,
      id: "approval-1",
      totpCode: "123456",
    });

    expect(result.execution.ok).toBe(true);
    expect(executeApprovalPolicyMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.adminApprovalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "approval-1", status: "EXECUTION_FAILED" },
        data: expect.objectContaining({ status: "EXECUTING" }),
      })
    );
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "admin_approval_retried" })
    );
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "admin_approval_executed" })
    );
  });

  it("非 owner 不能重试 AUTO 审批", async () => {
    prismaMock.adminApprovalRequest.findUnique.mockResolvedValue(
      makeRequest({ status: "EXECUTION_FAILED" })
    );
    await expect(
      retryApprovalRequest({
        admin: OPS,
        id: "approval-1",
        totpCode: "123456",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(executeApprovalPolicyMock).not.toHaveBeenCalled();
  });
});

describe("approveApprovalRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adminApprovalRequest.findUnique.mockReset();
  });

  it("不能批准针对自己的高风险申请", async () => {
    prismaMock.adminApprovalRequest.findUnique.mockResolvedValue(
      makeRequest({
        policyKey: "totp.recovery.issue",
        executionMode: "REQUESTER",
        targetType: "admin",
        targetId: OWNER.id,
      })
    );

    await expect(
      approveApprovalRequest({
        admin: OWNER,
        id: "approval-1",
        totpCode: "123456",
      })
    ).rejects.toMatchObject({ code: "SELF_APPROVAL_FORBIDDEN" });
  });
});

describe("expirePendingApprovals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("将超时 EXECUTING 标记为执行失败，便于重试", async () => {
    prismaMock.adminApprovalRequest.findMany
      .mockResolvedValueOnce([makeRequest({ status: "EXECUTING" })])
      .mockResolvedValueOnce([]);
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValueOnce({ count: 1 });

    const count = await expirePendingApprovals();

    expect(count).toBe(1);
    expect(prismaMock.adminApprovalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "EXECUTION_FAILED" }),
      })
    );
    expect(createAuditLogMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "admin_approval_execution_failed" })
    );
  });
});

describe("approvalSummary", () => {
  it("隐藏执行租约，并对导入预览令牌占位", () => {
    const summary = approvalSummary(
      makeRequest({
        policyKey: "spent.import.execute",
        action: "import_spent_records",
        targetType: "spent_import",
        targetId: null,
        targetSnapshot: { rowCount: 2, totalAmount: 100 },
        payload: { previewToken: "cipher-token", reason: "补录" },
      }) as unknown as Parameters<typeof approvalSummary>[0]
    );

    expect(summary).not.toHaveProperty("leaseToken");
    expect(summary).not.toHaveProperty("heartbeatAt");
    expect((summary.payload as Record<string, unknown>).previewToken).toContain("隐藏");
  });
});

describe("cleanupAdminApprovals", () => {
  it("清空导入类 payload 并按保留期删除终态审批", async () => {
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 3 });
    prismaMock.adminApprovalRequest.deleteMany.mockResolvedValue({ count: 5 });

    const result = await cleanupAdminApprovals(new Date("2026-01-01T00:00:00Z"));

    expect(result).toEqual({ stripped: 3, deleted: 5 });
    expect(prismaMock.adminApprovalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ policyKey: "spent.import.execute" }),
        data: { payload: { cleaned: true } },
      })
    );
    expect(prismaMock.adminApprovalRequest.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: expect.any(Object) }),
      })
    );
  });
});

describe("reconcileStaleApprovedApprovals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.adminApprovalRequest.findMany.mockResolvedValue([]);
  });

  it("审批人失效时落 EXECUTION_FAILED，并使用稳定通知键", async () => {
    const failed = makeRequest({
      status: "APPROVED",
      approverId: "owner-gone",
      approverEmail: "gone@test.com",
      approverName: "Gone",
      approvedAt: new Date(Date.now() - 5 * 60 * 1000),
    });
    prismaMock.adminApprovalRequest.findMany.mockResolvedValue([
      {
        id: failed.id,
        policyKey: failed.policyKey,
        requesterId: failed.requesterId,
        approverId: failed.approverId,
        requesterName: failed.requesterName,
        requesterEmail: failed.requesterEmail,
      },
    ]);
    prismaMock.adminApprovalRequest.findUnique.mockResolvedValue(failed);
    prismaMock.admin.findFirst.mockResolvedValue(null);

    const executed = await reconcileStaleApprovedApprovals(new Date());

    expect(executed).toBe(0);
    expect(prismaMock.adminApprovalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: failed.id, status: "APPROVED" },
        data: expect.objectContaining({ status: "EXECUTION_FAILED" }),
      })
    );
    expect(notifyOperationalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `approval:${failed.id}:compensation-failed:APPROVER_INACTIVE`,
      })
    );
  });

  it("执行器失败（非抛出）时发送失败通知", async () => {
    const failed = makeRequest({
      status: "APPROVED",
      approverId: "owner-1",
      approvedAt: new Date(Date.now() - 5 * 60 * 1000),
    });
    prismaMock.adminApprovalRequest.findMany.mockResolvedValue([
      {
        id: failed.id,
        policyKey: failed.policyKey,
        requesterId: failed.requesterId,
        approverId: failed.approverId,
        requesterName: failed.requesterName,
        requesterEmail: failed.requesterEmail,
      },
    ]);
    prismaMock.adminApprovalRequest.findUnique.mockResolvedValue(failed);
    prismaMock.admin.findFirst.mockResolvedValue({ id: "owner-1" });
    executeApprovalPolicyMock.mockRejectedValue(
      new AdminApprovalError("EXECUTION_FAILED", "boom", 500)
    );

    const executed = await reconcileStaleApprovedApprovals(new Date());

    expect(executed).toBe(0);
    expect(notifyOperationalMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `approval:${failed.id}:compensated-failed`,
      })
    );
  });
});

describe("retryApprovalRequest recovery code", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.adminApprovalRequest.updateMany.mockResolvedValue({ count: 1 });
    executeApprovalPolicyMock.mockResolvedValue({ resultMeta: {} });
  });

  it("恢复码申请只允许当前审批人重试领取", async () => {
    prismaMock.adminApprovalRequest.findUnique.mockResolvedValue(
      makeRequest({
        status: "EXECUTION_FAILED",
        policyKey: "totp.recovery.issue",
        action: "admin_totp_recovery_issued",
        targetType: "admin",
        targetId: "admin-target",
        approverId: "owner-2",
        approverEmail: "owner2@test.com",
        approverName: "Owner 2",
        approvedAt: new Date(),
      })
    );
    prismaMock.admin.findFirst.mockResolvedValue({ id: "owner-2" });

    await expect(
      retryApprovalRequest({ admin: OWNER, id: "approval-1", totpCode: "123456" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(executeApprovalPolicyMock).not.toHaveBeenCalled();
  });
});
