/**
 * 账号注销执行任务测试（lib/account-deletion.ts）
 * 覆盖：抢占幂等（未抢到不执行）、会话撤销调用、子站 purge 失败置 FAILED 待重试（含目标名）、
 *       匿名化字段与 PII 清理（UserConsent 撤销 / sessionsInvalidatedAt / 兑换单快照脱敏 /
 *       SpentImportRow 手机号匿名化 / 双手机号哈希清理 LoginAttempt）、
 *       占位手机号含 userId（同号复用二次注销不冲突）、头像生命周期清理 fail-soft、
 *       ExternalIdentity 删除、回执短信 fail-soft 与 notifyUser 开关、
 *       重试上限转人工告警、24 小时到期提醒
 */
import { createHash } from "crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUpdateMany = vi.fn();
const mockFindUnique = vi.fn();
const mockFindMany = vi.fn();
const mockRequestUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
const mockUserFindFirst = vi.fn();
const mockUserUpdate = vi.fn();
const mockTransaction = vi.fn();
// 事务内操作
const mockTxIdentityDeleteMany = vi.fn();
const mockTxPasswordHistoryDeleteMany = vi.fn();
const mockTxSmsCodeDeleteMany = vi.fn();
const mockTxLoginAttemptDeleteMany = vi.fn();
const mockTxUserAddressDeleteMany = vi.fn();
const mockTxWebhookFailureDeleteMany = vi.fn();
const mockTxRefreshTokenDeleteMany = vi.fn();
const mockTxRefreshTokenUpdateMany = vi.fn();
const mockTxOAuthSessionFindMany = vi.fn();
const mockTxOAuthSessionUpdateMany = vi.fn();
const mockTxUserConsentUpdateMany = vi.fn();
const mockTxPointRedemptionUpdateMany = vi.fn();
const mockTxPointRedemptionFindMany = vi.fn();
const mockTxSpentImportRowUpdateMany = vi.fn();
const mockTxSpentSyncRecordUpdateMany = vi.fn();
const mockTxSpentAdjustmentUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
const mockTxUserFindFirst = vi.fn();
const mockTxUserUpdate = vi.fn();
const mockTxPointBalanceFindUnique = vi.fn();
const mockTxPointBalanceUpdateMany = vi.fn();
const mockTxPointLedgerCreate = vi.fn();
const mockTxPointLedgerUpdateMany = vi.fn();

const mockPurgeUserFromSubsites = vi.fn();
const mockPurgeAvatarAssets = vi.fn();
const mockKfFindMany = vi.fn();
const mockPurgeKfExternalUser = vi.fn();
const mockDeleteOSSFiles = vi.fn();
const mockDeleteSpentProofFile = vi.fn();
const mockSpentProofFindMany = vi.fn();
const mockQuiesce = vi.fn();
const mockDispatchStatusWebhook = vi.fn();
const mockRunAfterResponse = vi.fn((task: () => Promise<void>) => {
  void task();
});
const mockCreateAuditLog = vi.fn();
const mockBeginAuditLog = vi.fn();
const mockFinishAuditLog = vi.fn();
const mockSendReceipt = vi.fn();
const mockSendReminder = vi.fn();
const mockEnqueueNotification = vi.fn();
const mockError = vi.fn();
const mockWarn = vi.fn();
const mockInfo = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    accountDeletionRequest: {
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findMany: (...args: unknown[]) => mockFindMany(...args),
      update: (...args: unknown[]) => mockRequestUpdate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
    },
    spentAdjustmentApplication: {
      findMany: (...args: unknown[]) => mockSpentProofFindMany(...args),
    },
    pointRedemption: {
      findMany: (...args: unknown[]) => mockTxPointRedemptionFindMany(...args),
    },
    kfIdentityLink: {
      findMany: (...args: unknown[]) => mockKfFindMany(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

vi.mock("@/lib/advisor-internal", () => ({
  purgeUserFromSubsites: (...args: unknown[]) => mockPurgeUserFromSubsites(...args),
}));

vi.mock("@/lib/kf-pii", () => ({
  purgeKfExternalUser: (...args: unknown[]) => mockPurgeKfExternalUser(...args),
}));

vi.mock("@/lib/avatar-assets", () => ({
  purgeAvatarAssets: (...args: unknown[]) => mockPurgeAvatarAssets(...args),
}));

vi.mock("@/lib/ali-oss", () => ({
  deleteOSSFiles: (...args: unknown[]) => mockDeleteOSSFiles(...args),
  deletePrivateOSSObject: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/upload", () => ({
  deleteUploadedFile: (...args: unknown[]) => mockDeleteOSSFiles(...args),
}));

vi.mock("@/lib/spent-adjustment-files", () => ({
  deleteSpentProofFile: (...args: unknown[]) => mockDeleteSpentProofFile(...args),
}));

vi.mock("@/lib/user-status", () => ({
  quiesceUserSessions: (...args: unknown[]) => mockQuiesce(...args),
}));

vi.mock("@/lib/webhook", () => ({
  dispatchStatusChangeWebhook: (...args: unknown[]) => mockDispatchStatusWebhook(...args),
  getStatusChangeWebhookTargets: () => [
    { url: "https://sub.example.com/hook", clientId: "sub", clientName: "sub" },
  ],
  toWebhookStatus: (status: string) => status,
}));

vi.mock("@/lib/alert-notify", () => ({
  runAfterResponse: (...args: unknown[]) =>
    (mockRunAfterResponse as (...args: unknown[]) => unknown)(...args),
}));

vi.mock("@/lib/audit", () => ({
  createAuditLog: (...args: unknown[]) => mockCreateAuditLog(...args),
  beginAuditLog: (...args: unknown[]) => mockBeginAuditLog(...args),
  finishAuditLog: (...args: unknown[]) => mockFinishAuditLog(...args),
}));

vi.mock("@/lib/sms", () => ({
  sendAccountDeletedNotification: (...args: unknown[]) => mockSendReceipt(...args),
  sendAccountDeletionReminder: (...args: unknown[]) => mockSendReminder(...args),
}));

vi.mock("@/lib/notification-outbox", () => ({
  enqueueNotification: (...args: unknown[]) => mockEnqueueNotification(...args),
  purgeNotificationOutboxForUser: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/auth-security", () => ({
  // 用真实 SHA-256 保留输入敏感性：H1 回归测试依赖「同号不同 userId → 不同占位值」
  hashIdentifier: (s: string) => createHash("sha256").update(s).digest("hex"),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: {
    error: (...args: unknown[]) => mockError(...args),
    warn: (...args: unknown[]) => mockWarn(...args),
    info: (...args: unknown[]) => mockInfo(...args),
    log: vi.fn(),
    debug: vi.fn(),
  },
}));

import {
  executeAccountDeletion,
  executeDueAccountDeletions,
  MAX_DELETION_ATTEMPTS,
} from "@/lib/account-deletion";

const activeUser = { id: "user-1", phone: "13800138000", avatar: null, status: "ACTIVE" };

/** 与实现一致的占位手机号期望值（哈希输入含 userId） */
function expectedPlaceholder(phone: string, userId: string): string {
  return `deleted_${createHash("sha256").update(`${phone}:${userId}`).digest("hex").slice(0, 16)}`;
}

/** 与实现一致的标识符哈希期望值 */
function expectedHash(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** 构造事务 mock：直接以 tx 调用回调 */
function mockTxSuccess() {
  mockTransaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb({
      externalIdentity: { deleteMany: mockTxIdentityDeleteMany },
      passwordHistory: { deleteMany: mockTxPasswordHistoryDeleteMany },
      smsCode: { deleteMany: mockTxSmsCodeDeleteMany },
      loginAttempt: { deleteMany: mockTxLoginAttemptDeleteMany },
      userAddress: { deleteMany: mockTxUserAddressDeleteMany },
      webhookDeliveryFailure: { deleteMany: mockTxWebhookFailureDeleteMany },
      refreshToken: {
        deleteMany: mockTxRefreshTokenDeleteMany,
        updateMany: mockTxRefreshTokenUpdateMany,
      },
      oAuthSession: {
        findMany: mockTxOAuthSessionFindMany,
        updateMany: mockTxOAuthSessionUpdateMany,
      },
      userConsent: { updateMany: mockTxUserConsentUpdateMany },
      consentEvent: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      privacyConsent: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      kfIdentityLink: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      pointRedemption: {
        findMany: mockTxPointRedemptionFindMany,
        updateMany: mockTxPointRedemptionUpdateMany,
      },
      pointRedemptionEvent: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      backchannelLogoutFailure: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      membershipLevelChange: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      pointBalance: {
        findUnique: mockTxPointBalanceFindUnique,
        updateMany: mockTxPointBalanceUpdateMany,
        upsert: vi.fn().mockResolvedValue({}),
      },
      pointLedger: {
        create: mockTxPointLedgerCreate,
        updateMany: mockTxPointLedgerUpdateMany,
      },
      spentImportRow: { updateMany: mockTxSpentImportRowUpdateMany },
      spentSyncRecord: { updateMany: mockTxSpentSyncRecordUpdateMany },
      spentAdjustmentApplication: { updateMany: mockTxSpentAdjustmentUpdateMany },
      product: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: "user-1" }]),
      user: { update: mockTxUserUpdate, findFirst: mockTxUserFindFirst },
    })
  );
}

describe("executeAccountDeletion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 默认：抢占成功 + 用户 ACTIVE + 子站 purge 成功 + 事务成功
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockFindUnique.mockResolvedValue({
      userId: "user-1",
      phoneHash: expectedHash("13800138000"),
      subsitesPurgedAt: null,
    });
    mockUserFindUnique.mockResolvedValue(activeUser);
    mockUserFindFirst.mockResolvedValue(null);
    mockUserUpdate.mockResolvedValue({});
    mockPurgeUserFromSubsites.mockResolvedValue({ ok: true });
    mockPurgeAvatarAssets.mockResolvedValue({ failed: 0 });
    mockKfFindMany.mockResolvedValue([]);
    mockPurgeKfExternalUser.mockResolvedValue(undefined);
    mockDeleteOSSFiles.mockResolvedValue(undefined);
    mockDeleteSpentProofFile.mockResolvedValue(true);
    mockSpentProofFindMany.mockResolvedValue([]);
    mockQuiesce.mockResolvedValue(undefined);
    mockTxPointRedemptionFindMany.mockResolvedValue([]);
    mockTxPointBalanceFindUnique.mockResolvedValue({ available: 0, frozen: 0 });
    mockTxPointBalanceUpdateMany.mockResolvedValue({ count: 1 });
    mockTxPointLedgerCreate.mockResolvedValue({});
    mockTxPointLedgerUpdateMany.mockResolvedValue({ count: 0 });
    mockTxSpentSyncRecordUpdateMany.mockResolvedValue({ count: 0 });
    mockTxUserFindFirst.mockResolvedValue(null);
    mockTxSpentAdjustmentUpdateMany.mockResolvedValue({ count: 0 });
    mockTxSuccess();
    mockRequestUpdate.mockResolvedValue({ attempts: 1 });
    mockCreateAuditLog.mockResolvedValue(true);
    mockBeginAuditLog.mockResolvedValue("audit-1");
    mockFinishAuditLog.mockResolvedValue(true);
    mockEnqueueNotification.mockResolvedValue("outbox-1");
    mockDispatchStatusWebhook.mockResolvedValue(undefined);
  });

  it("抢占失败（已撤回/已完成/并发被抢）：返回 skipped，不执行任何副作用", async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 });
    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("skipped");
    expect(mockQuiesce).not.toHaveBeenCalled();
    expect(mockPurgeUserFromSubsites).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("抢占条件含到期与状态约束，且 attempts 递增", async () => {
    await executeAccountDeletion("req-1");
    const claimArgs = mockUpdateMany.mock.calls[0][0];
    expect(claimArgs.where.id).toBe("req-1");
    expect(claimArgs.where.scheduledAt.lte).toBeInstanceOf(Date);
    expect(claimArgs.data).toEqual(
      expect.objectContaining({
        status: "RUNNING",
        attempts: { increment: 1 },
        lastError: null,
        lockedAt: expect.any(Date),
        leaseToken: expect.any(String),
      })
    );
  });

  it("审计不可用时拒绝执行注销", async () => {
    mockBeginAuditLog.mockResolvedValueOnce(null);

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("failed");
    expect(mockQuiesce).not.toHaveBeenCalled();
    expect(mockPurgeUserFromSubsites).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({
        status: "FAILED",
        lastError: "account_deletion_audit_unavailable",
      }),
    });
  });

  it("成功路径：会话撤销 → 子站 purge → 事务匿名化 → COMPLETED + 回执短信 + 审计", async () => {
    mockTxSpentAdjustmentUpdateMany.mockResolvedValue({ count: 2 });
    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    // 注销前置只静默撤销会话，不改变状态、不发 deleted webhook
    expect(mockQuiesce).toHaveBeenCalledWith("user-1");
    // 子站 purge 携带 userId（多目标遍历逻辑由 purgeUserFromSubsites 内部负责）
    expect(mockPurgeUserFromSubsites).toHaveBeenCalledWith("user-1", {
      phone: "13800138000",
    });

    // 事务内：ExternalIdentity 删除 + PII 衍生数据清理
    expect(mockTxIdentityDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(mockTxSmsCodeDeleteMany).toHaveBeenCalledWith({ where: { phone: "13800138000" } });
    expect(mockTxRefreshTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(mockTxUserAddressDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    // 登录尝试：userId 维度 + 手机号哈希维度（申请时/执行时两个哈希去重后合并清理）
    expect(mockTxLoginAttemptDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(mockTxLoginAttemptDeleteMany).toHaveBeenCalledWith({
      where: { identifier: { in: [expectedHash("13800138000")] } },
    });

    // 匿名化字段：phone 占位（含 userId 哈希）、凭据/资料/微信列清空、status=DELETED（不物理删除）
    const updateArgs = mockTxUserUpdate.mock.calls[0][0];
    expect(updateArgs.data.phone).toBe(expectedPlaceholder("13800138000", "user-1"));
    expect(updateArgs.data.phone).toMatch(/^deleted_/);
    expect(updateArgs.data.phone.length).toBeLessThanOrEqual(24);
    expect(updateArgs.data).toMatchObject({
      phoneVerified: false,
      password: null,
      nickname: null,
      avatar: null,
      birthday: null,
      gender: null,
      wechatOpenId: null,
      wechatUnionId: null,
      status: "DELETED",
    });
    // sessionsInvalidatedAt：本地校验的 JWT 即时失效
    expect(updateArgs.data.sessionsInvalidatedAt).toBeInstanceOf(Date);

    // UserConsent 撤销（与管理端删除同口径）
    expect(mockTxUserConsentUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });

    // 积分兑换单：待履约取消 + 全量清空收货快照 PII
    // 本用例无待履约兑换：仅执行全量 PII 脱敏，不写作废流水
    expect(mockTxPointRedemptionUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      data: {
        recipient: null,
        phone: null,
        address: null,
        carrier: null,
        waybillNo: null,
        cancelNote: null,
        afterSalesReason: null,
        afterSalesImages: [],
        afterSalesReviewedById: null,
        afterSalesReviewNote: null,
        inspectionNote: null,
        returnWaybillNo: null,
        returnCarrier: null,
      },
    });
    expect(mockTxPointLedgerCreate).not.toHaveBeenCalled();

    // 消费导入行内手机号匿名化为同一占位值
    expect(mockTxSpentImportRowUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      data: { phone: expectedPlaceholder("13800138000", "user-1"), note: null },
    });

    // 补录凭证/备注脱敏 + 待审核申请自动关闭（避免注销用户长期占用审核队列）
    expect(mockTxSpentAdjustmentUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      data: { images: [], note: null, dealerName: null },
    });
    expect(mockTxSpentAdjustmentUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", status: "PENDING" },
      data: {
        status: "REJECTED",
        reviewNote: "用户账号已注销，申请自动关闭",
        reviewedAt: expect.any(Date),
      },
    });

    // 收尾：COMPLETED + 回执短信发往注销前号码 + 审计不含明文手机号
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({ status: "COMPLETED" }),
    });
    expect(mockEnqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account_deleted",
        recipient: { phone: "13800138000" },
      })
    );
    expect(mockBeginAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "account_deletion_execute",
        targetType: "user",
        targetId: "user-1",
      })
    );
    const auditCall = mockFinishAuditLog.mock.calls.find(
      (call) => call[1] === "SUCCESS" && call[2]?.pendingSpentAdjustmentsClosed === 2
    );
    expect(auditCall).toBeDefined();
    const auditDetail = auditCall?.[2];
    expect(JSON.stringify(auditDetail)).not.toContain("13800138000");

    expect(mockDispatchStatusWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        oldStatus: "ACTIVE",
        newStatus: "deleted",
        source: "self_service",
      }),
      expect.any(Array)
    );
  });

  it("注销时删除售后凭证并清空撤销历史文本", async () => {
    const image =
      "private-local:spent-adjustments/user-1/123e4567-e89b-42d3-a456-426614174000.webp";
    mockTxPointRedemptionFindMany.mockReset();
    mockTxPointRedemptionFindMany
      .mockResolvedValueOnce([{ afterSalesImages: [image] }])
      .mockResolvedValue([]);

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockDeleteSpentProofFile).toHaveBeenCalledWith(image, "user-1");
    expect(mockTxSpentAdjustmentUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      data: { reviewNote: null, lastReviewNote: null, undoReason: null },
    });
  });

  it("H1 回归：同一手机号被复用后两个用户先后注销，占位值不同且均成功（不再 P2002）", async () => {
    mockFindUnique.mockResolvedValueOnce({ userId: "user-1", phoneHash: null });
    mockUserFindUnique.mockResolvedValueOnce(activeUser);
    const first = await executeAccountDeletion("req-1");
    const firstPhone = mockTxUserUpdate.mock.calls[0][0].data.phone;

    vi.clearAllMocks();
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockFindUnique.mockResolvedValueOnce({ userId: "user-2", phoneHash: null });
    mockUserFindUnique.mockResolvedValueOnce({ ...activeUser, id: "user-2" });
    mockPurgeUserFromSubsites.mockResolvedValue({ ok: true });
    mockQuiesce.mockResolvedValue(undefined);
    mockTxPointRedemptionFindMany.mockResolvedValue([]);
    mockTxSuccess();
    mockRequestUpdate.mockResolvedValue({ attempts: 1 });
    const second = await executeAccountDeletion("req-2");
    const secondPhone = mockTxUserUpdate.mock.calls[0][0].data.phone;

    expect(first).toBe("completed");
    expect(second).toBe("completed");
    expect(firstPhone).toBe(expectedPlaceholder("13800138000", "user-1"));
    expect(secondPhone).toBe(expectedPlaceholder("13800138000", "user-2"));
    expect(firstPhone).not.toBe(secondPhone);
  });

  it("L7：冷静期内换绑手机号——LoginAttempt 按申请时与执行时两个号码哈希清理", async () => {
    // 申请时号码 13900139000（phoneHash），执行时已换绑为 13800138000
    mockFindUnique.mockResolvedValue({ userId: "user-1", phoneHash: expectedHash("13900139000") });

    await executeAccountDeletion("req-1");

    expect(mockTxLoginAttemptDeleteMany).toHaveBeenCalledWith({
      where: {
        identifier: { in: [expectedHash("13900139000"), expectedHash("13800138000")] },
      },
    });
  });

  it("L7 兼容：存量申请无 phoneHash 时仅按当前号码哈希清理", async () => {
    mockFindUnique.mockResolvedValue({ userId: "user-1", phoneHash: null });

    await executeAccountDeletion("req-1");

    expect(mockTxLoginAttemptDeleteMany).toHaveBeenCalledWith({
      where: { identifier: { in: [expectedHash("13800138000")] } },
    });
  });

  it("M4：头像为站内相对路径时使用本地存储删除", async () => {
    mockUserFindUnique.mockResolvedValue({ ...activeUser, avatar: "/uploads/2026-01-01/abc.png" });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockPurgeAvatarAssets).toHaveBeenCalledWith("user-1");
    const deleteOrder = mockPurgeAvatarAssets.mock.invocationCallOrder[0];
    const txOrder = mockTransaction.mock.invocationCallOrder[0];
    expect(deleteOrder).toBeLessThan(txOrder);
  });

  it("M4b：注销时通过 deleteSpentProofFile 删除凭证，且不直接删任意 /uploads 文件", async () => {
    const localKey =
      "private-local:spent-adjustments/user-1/123e4567-e89b-42d3-a456-426614174000.webp";
    const publicPath = "/uploads/images/NIHPLOD-logo.png";
    mockSpentProofFindMany.mockResolvedValue([{ images: [localKey, publicPath] }]);

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockDeleteSpentProofFile).toHaveBeenCalledWith(localKey, "user-1");
    expect(mockDeleteSpentProofFile).toHaveBeenCalledWith(publicPath, "user-1");
    // 凭证删除走专用 helper，不能回退到 deleteUploadedFile 直接删公开文件
    expect(mockDeleteOSSFiles).not.toHaveBeenCalledWith(publicPath);
  });

  it("M4c：单个凭证删除失败不阻断注销，并在审计中标记 proofPurgeFailed", async () => {
    mockSpentProofFindMany.mockResolvedValue([
      {
        images: [
          "private-local:spent-adjustments/user-1/123e4567-e89b-42d3-a456-426614174000.webp",
        ],
      },
    ]);
    mockDeleteSpentProofFile.mockRejectedValueOnce(new Error("fs error"));

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    const auditCall = mockFinishAuditLog.mock.calls.find(
      (call) => call[1] === "SUCCESS" && call[2]?.proofPurgeFailed === true
    );
    expect(auditCall).toBeDefined();
  });

  it("M4：头像为完整 URL 时原样交给头像生命周期清理", async () => {
    mockUserFindUnique.mockResolvedValue({
      ...activeUser,
      avatar: "https://cdn.example.com/uploads/x.png",
    });

    await executeAccountDeletion("req-1");

    expect(mockPurgeAvatarAssets).toHaveBeenCalledWith("user-1");
  });

  it("M4：头像删除失败不阻断注销（fail-soft），审计详情记录 avatarPurgeFailed", async () => {
    mockUserFindUnique.mockResolvedValue({ ...activeUser, avatar: "/uploads/a.png" });
    mockPurgeAvatarAssets.mockResolvedValue({ failed: 1 });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    const auditCall = mockFinishAuditLog.mock.calls.find(
      (call) => call[1] === "SUCCESS" && call[2]?.avatarPurgeFailed === true
    );
    expect(auditCall).toBeDefined();
  });

  it("无头像时跳过 OSS 清理", async () => {
    await executeAccountDeletion("req-1");
    expect(mockDeleteOSSFiles).not.toHaveBeenCalled();
  });

  it("notifyUser=false（管理端删除路径）不发送回执短信", async () => {
    const result = await executeAccountDeletion("req-1", { notifyUser: false });

    expect(result).toBe("completed");
    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });

  it("子站 purge 失败：置 FAILED + lastError（含目标名），匿名化事务未执行，待下次重试", async () => {
    mockPurgeUserFromSubsites.mockResolvedValue({
      ok: false,
      target: "advisor",
      code: "UPSTREAM_ERROR",
      message: "子站服务连接失败",
    });
    mockRequestUpdate.mockResolvedValue({ attempts: 1 });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("failed");
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({
        status: "FAILED",
        lastError: expect.stringContaining("subsite_purge_failed:advisor"),
      }),
    });
    expect(mockEnqueueNotification).not.toHaveBeenCalled();
    expect(mockFinishAuditLog).toHaveBeenCalledWith(
      "audit-1",
      "FAILURE",
      expect.objectContaining({
        error: expect.stringContaining("subsite_purge_failed:advisor"),
      })
    );
  });

  it("子站 purge 全部成功（含未配置目标被跳过后返回 ok）：注销继续执行", async () => {
    // NOT_CONFIGURED 目标的跳过逻辑在 purgeUserFromSubsites 内部（见其单测）；
    // 执行器只需确认 ok 结果下全流程完成
    mockPurgeUserFromSubsites.mockResolvedValue({ ok: true });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockTxUserUpdate).toHaveBeenCalled();
  });

  it("回执短信异常不阻断：申请仍置 COMPLETED（fail-soft）", async () => {
    mockEnqueueNotification.mockRejectedValue(new Error("sms gateway down"));

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({ status: "COMPLETED" }),
    });
  });

  it("事务异常：置 FAILED + lastError", async () => {
    mockTransaction.mockRejectedValue(new Error("db deadlock"));
    mockRequestUpdate.mockResolvedValue({ attempts: 2 });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("failed");
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({ status: "FAILED", lastError: "db deadlock" }),
    });
  });

  it("达到重试上限：error 级告警转人工", async () => {
    mockTransaction.mockRejectedValue(new Error("db deadlock"));
    mockFindUnique.mockResolvedValue({
      userId: "user-1",
      phoneHash: expectedHash("13800138000"),
      attempts: MAX_DELETION_ATTEMPTS,
    });

    await executeAccountDeletion("req-1");

    expect(mockError).toHaveBeenCalledWith(expect.stringContaining("转人工处理"));
  });

  it("用户已 DELETED 且子站已清理：幂等重入直接置 COMPLETED，不重复执行", async () => {
    mockUserFindUnique.mockResolvedValue({ ...activeUser, status: "DELETED" });
    mockFindUnique.mockResolvedValue({
      userId: "user-1",
      phoneHash: expectedHash("13800138000"),
      subsitesPurgedAt: new Date(),
    });

    const result = await executeAccountDeletion("req-1");

    expect(result).toBe("completed");
    expect(mockQuiesce).not.toHaveBeenCalled();
    expect(mockPurgeUserFromSubsites).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "req-1", status: "RUNNING" }),
      data: expect.objectContaining({ status: "COMPLETED" }),
    });
  });
});

describe("executeDueAccountDeletions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateMany.mockResolvedValue({ count: 0 }); // 默认抢占失败（无实际执行）
    mockRequestUpdate.mockResolvedValue({ attempts: 1 });
  });

  it("到期前 24 小时窗口内的 PENDING 申请发送提醒短信", async () => {
    const scheduledAt = new Date(Date.now() + 24.5 * 60 * 60 * 1000);
    mockFindMany
      // 第一次调用：到期申请扫描（空）
      .mockResolvedValueOnce([])
      // 第二次调用：提醒窗口扫描
      .mockResolvedValueOnce([{ userId: "user-1", scheduledAt }]);
    mockUserFindUnique.mockResolvedValue({ phone: "13800138000" });

    const result = await executeDueAccountDeletions();

    expect(result.reminded).toBe(1);
    expect(mockEnqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "account_deletion_reminder",
        recipient: { phone: "13800138000" },
        payload: { scheduledAt: scheduledAt.toISOString() },
      })
    );
  });

  it("提醒短信对占位手机号（wx_）跳过", async () => {
    mockFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ userId: "user-1", scheduledAt: new Date() }]);
    mockUserFindUnique.mockResolvedValue({ phone: "wx_abc123" });

    const result = await executeDueAccountDeletions();

    expect(result.reminded).toBe(0);
    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });

  it("提醒短信发送失败不影响整体结果（fail-soft）", async () => {
    mockFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ userId: "user-1", scheduledAt: new Date() }]);
    mockUserFindUnique.mockResolvedValue({ phone: "13800138000" });
    mockEnqueueNotification.mockRejectedValue(new Error("sms down"));

    const result = await executeDueAccountDeletions();

    expect(result.reminded).toBe(0);
    expect(mockWarn).toHaveBeenCalled();
  });

  it("purges KF external identity before deleting local mapping", async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockFindUnique.mockResolvedValue({
      userId: "user-1",
      phoneHash: expectedHash("13800138000"),
    });
    mockUserFindUnique.mockResolvedValue(activeUser);
    mockKfFindMany.mockResolvedValue([
      { openKfid: "wk-1", externalUserId: "wm-1" },
    ]);

    await executeAccountDeletion("req-1");

    expect(mockPurgeKfExternalUser).toHaveBeenCalledWith("wk-1", "wm-1");
  });
});
