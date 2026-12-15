import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./prisma";
import {
  createAuditLogStrict,
  createAuditLogTx,
  type AuditAction,
  type AuditTargetType,
} from "./audit";
import { adjustPoints } from "./points-ledger";
import { cancelRedemption } from "./point-gifts";
import { refundAfterSales } from "./redemption-state-machine";
import { reviewApplication, undoApplication } from "./spent-adjustments";
import {
  executeImportBatch,
  undoImportBatch,
  verifyImportPreviewToken,
  type ExecuteRowInput,
} from "./spent-import";
import { deleteAdminsSafely } from "./admin-safety";
import { revokeSubsiteAdminSessionsSafe } from "./subsites-admin-session";
import { changeUserStatus } from "./user-status";
import { DELETION_LEASE_MS, DELETION_STATUS, executeAccountDeletion } from "./account-deletion";
import { hashIdentifier } from "./auth-security";
import { createAdminTotpRecovery } from "./admin-totp-recovery";
import { recordSsoEvent } from "./sso-audit";
import { maskPhone } from "./mask-phone";
import { enqueueSecurityActionNotification } from "./security-notify";
import { AdminApprovalError } from "./admin-approval-errors";
import {
  adminDeletePayloadSchema,
  adminStatusPayloadSchema,
  pointsAdjustPayloadSchema,
  redemptionCancelPayloadSchema,
  redemptionRefundPayloadSchema,
  spentImportExecutePayloadSchema,
  spentImportUndoPayloadSchema,
  spentReviewApprovePayloadSchema,
  spentReviewUndoPayloadSchema,
  totpRecoveryPayloadSchema,
  userDeletePayloadSchema,
  userStatusPayloadSchema,
  userPhoneChangePayloadSchema,
  userAccountMergePayloadSchema,
  type ApprovalPolicyKey,
} from "./admin-approval-policy";
import { AccountSecurityError, changeUserPhoneByAdmin } from "./admin-account-security";
import { mergeUserAccounts } from "./admin-account-merge";

export interface ApprovalExecutorContext {
  approvalId: string;
  policyKey: ApprovalPolicyKey;
  payload: Record<string, unknown>;
  targetId: string | null;
  targetLabel: string | null;
  targetSnapshot: Record<string, unknown> | null;
  /** 申请人填写的审批原因（用于删除原因等业务留痕） */
  reason: string;
  requester: {
    id: string;
    email: string | null;
    name: string | null;
    role: string;
  };
  approver: {
    id: string;
    email: string | null;
    name: string | null;
    role: string;
  };
}

export interface ApprovalExecutorResult {
  resultMeta?: Record<string, unknown>;
  secret?: string;
}

function assertSnapshot(ctx: ApprovalExecutorContext, checks: Record<string, unknown>): void {
  for (const [key, actual] of Object.entries(checks)) {
    const expected = ctx.targetSnapshot?.[key];
    if (expected !== undefined && expected !== actual) {
      throw new AdminApprovalError("STALE", "目标数据已变化，请重新发起申请", 409);
    }
  }
}

type ExecutorAuditParams = {
  ctx: ApprovalExecutorContext;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  targetLabel?: string | null;
  detail?: Record<string, unknown>;
};

function executorAuditEntry(params: ExecutorAuditParams) {
  return {
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId ?? undefined,
    targetLabel: params.targetLabel ?? undefined,
    detail: {
      ...params.detail,
      approvalId: params.ctx.approvalId,
      requesterId: params.ctx.requester.id,
      approverId: params.ctx.approver.id,
    },
    actorType: "ADMIN" as const,
    actorEmail: params.ctx.approver.email ?? undefined,
    actorName: params.ctx.approver.name ?? undefined,
    actorRole: params.ctx.approver.role,
    authMethod: "approval" as const,
    adminId: params.ctx.approver.id,
  };
}

async function writeExecutorAudit(params: ExecutorAuditParams): Promise<void> {
  try {
    await createAuditLogStrict(executorAuditEntry(params));
  } catch {
    throw new AdminApprovalError("AUDIT_UNAVAILABLE", "审计写入失败，请人工核查审批执行结果", 500);
  }
}

async function writeExecutorAuditTx(
  tx: Prisma.TransactionClient,
  params: ExecutorAuditParams
): Promise<void> {
  try {
    await createAuditLogTx(tx, executorAuditEntry(params));
  } catch {
    throw new AdminApprovalError("AUDIT_UNAVAILABLE", "审计写入失败，请人工核查审批执行结果", 500);
  }
}

async function executePointsAdjust(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = pointsAdjustPayloadSchema.parse(ctx.payload);
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, status: true },
  });
  if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
  if (user.status === "DELETED") {
    throw new AdminApprovalError("TARGET_DELETED", "已注销用户不可调整积分", 409);
  }
  assertSnapshot(ctx, { status: user.status });

  const reference = `approval:${ctx.approvalId}`;
  const result = await prisma.$transaction(async (tx) => {
    const adjusted = await adjustPoints(tx, {
      userId: payload.userId,
      amount: payload.amount,
      reference,
      note: payload.note,
    });
    if (adjusted.duplicated) return { duplicated: true, available: null as number | null };

    const balance = await tx.pointBalance.findUnique({
      where: { userId: payload.userId },
      select: { available: true },
    });
    const available = balance?.available ?? 0;
    await createAuditLogTx(tx, {
      action: "user_points_adjust",
      targetType: "user",
      targetId: payload.userId,
      detail: {
        amount: payload.amount,
        note: payload.note,
        reference,
        balanceAfter: available,
        approvalId: ctx.approvalId,
        requesterId: ctx.requester.id,
        approverId: ctx.approver.id,
      },
      actorType: "ADMIN",
      actorEmail: ctx.approver.email ?? undefined,
      actorName: ctx.approver.name ?? undefined,
      actorRole: ctx.approver.role,
      authMethod: "approval",
      adminId: ctx.approver.id,
    });
    return { duplicated: false, available };
  });

  return { resultMeta: result };
}

async function executeRedemptionCancel(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = redemptionCancelPayloadSchema.parse(ctx.payload);
  const redemption = await prisma.pointRedemption.findUnique({
    where: { id: payload.redemptionId },
    select: { id: true, userId: true, points: true, status: true, productName: true },
  });
  if (!redemption) throw new AdminApprovalError("TARGET_NOT_FOUND", "兑换记录不存在", 404);
  if (redemption.status !== "PENDING") {
    throw new AdminApprovalError("STALE", "兑换记录已处理，申请已过期", 409);
  }
  assertSnapshot(ctx, { status: redemption.status, points: redemption.points });

  const result = await cancelRedemption({
    redemptionId: payload.redemptionId,
    note: payload.note,
    actorType: "ADMIN",
    actorId: ctx.approver.id,
  });
  if (!result.ok) {
    throw new AdminApprovalError(
      result.code === "ALREADY_PROCESSED" ? "STALE" : "EXECUTION_FAILED",
      result.code === "ALREADY_PROCESSED" ? "兑换记录已处理" : "取消兑换失败",
      result.code === "ALREADY_PROCESSED" ? 409 : 500
    );
  }

  await writeExecutorAudit({
    ctx,
    action: "point_redemption_cancel",
    targetType: "point_redemption",
    targetId: redemption.id,
    targetLabel: redemption.productName,
    detail: {
      refundedPoints: result.points ?? 0,
      note: payload.note ?? null,
      userId: redemption.userId,
    },
  });

  return { resultMeta: { refundedPoints: result.points ?? 0 } };
}

async function executeRedemptionRefund(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = redemptionRefundPayloadSchema.parse(ctx.payload);
  const redemption = await prisma.pointRedemption.findUnique({
    where: { id: payload.redemptionId },
    select: { id: true, userId: true, points: true, status: true, productName: true },
  });
  if (!redemption) throw new AdminApprovalError("TARGET_NOT_FOUND", "兑换记录不存在", 404);
  if (redemption.status !== "RETURNED") {
    throw new AdminApprovalError("STALE", "兑换记录不在待退款状态，申请已过期", 409);
  }
  assertSnapshot(ctx, { status: redemption.status, points: redemption.points });

  const result = await refundAfterSales({
    redemptionId: payload.redemptionId,
    adminId: ctx.approver.id,
    note: payload.note,
  });
  if (!result.ok) {
    const stale = result.code === "ALREADY_PROCESSED" || result.code === "USER_DELETED";
    throw new AdminApprovalError(
      stale ? "STALE" : "EXECUTION_FAILED",
      stale ? "兑换记录已处理或用户已注销" : "售后退款失败",
      stale ? 409 : 500
    );
  }

  await writeExecutorAudit({
    ctx,
    action: "point_redemption_refund",
    targetType: "point_redemption",
    targetId: redemption.id,
    targetLabel: redemption.productName,
    detail: {
      refundedPoints: result.points,
      note: payload.note ?? null,
      userId: redemption.userId,
    },
  });

  return { resultMeta: { refundedPoints: result.points } };
}

async function executeSpentReviewApprove(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = spentReviewApprovePayloadSchema.parse(ctx.payload);
  const application = await prisma.spentAdjustmentApplication.findUnique({
    where: { id: payload.applicationId },
    select: {
      id: true,
      userId: true,
      status: true,
      amountClaimed: true,
      reviewAmount: true,
      createdByAdminId: true,
    },
  });
  if (!application) throw new AdminApprovalError("TARGET_NOT_FOUND", "消费补录不存在", 404);
  if (application.status !== "PENDING") {
    throw new AdminApprovalError("STALE", "消费补录已处理，申请已过期", 409);
  }
  if (application.createdByAdminId && application.createdByAdminId === ctx.requester.id) {
    throw new AdminApprovalError(
      "SELF_REVIEW_FORBIDDEN",
      "不能通过审批审批自己代客提交的消费补录",
      403
    );
  }
  assertSnapshot(ctx, {
    status: application.status,
    amountClaimed: application.amountClaimed,
    reviewAmount: application.reviewAmount,
    createdByAdminId: application.createdByAdminId,
  });

  const result = await reviewApplication({
    applicationId: payload.applicationId,
    decision: "approve",
    adminId: ctx.approver.id,
    reviewAmount: payload.reviewAmount,
    reviewNote: payload.reviewNote,
    // 审批执行人只能是 owner（审批流程已校验），owner 允许自建自审。
    allowSelfReview: true,
    // owner 审批通过即视为已满足累计额度审批，不再重复触发累计校验。
    allowCumulativeOverride: true,
  });
  if (!result.ok) {
    throw new AdminApprovalError(
      result.code === "ALREADY_REVIEWED" ? "STALE" : "EXECUTION_FAILED",
      result.message,
      result.code === "ALREADY_REVIEWED" ? 409 : 400
    );
  }

  await writeExecutorAudit({
    ctx,
    action: "approve_spent_adjustment",
    targetType: "spent_adjustment",
    targetId: application.id,
    detail: {
      decision: "approve",
      reviewAmount: payload.reviewAmount,
      reviewNote: payload.reviewNote ?? null,
      userId: application.userId,
      amountClaimed: application.amountClaimed,
    },
  });

  return { resultMeta: { status: result.status } };
}

async function executeSpentReviewUndo(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = spentReviewUndoPayloadSchema.parse(ctx.payload);
  const application = await prisma.spentAdjustmentApplication.findUnique({
    where: { id: payload.applicationId },
    select: { id: true, userId: true, status: true, amountClaimed: true, reviewAmount: true },
  });
  if (!application) throw new AdminApprovalError("TARGET_NOT_FOUND", "消费补录不存在", 404);
  if (application.status !== "APPROVED") {
    throw new AdminApprovalError("STALE", "消费补录状态已变化，申请已过期", 409);
  }
  assertSnapshot(ctx, {
    status: application.status,
    amountClaimed: application.amountClaimed,
    reviewAmount: application.reviewAmount,
  });

  const result = await undoApplication({
    applicationId: payload.applicationId,
    adminId: ctx.approver.id,
    reason: ctx.reason,
  });
  if (!result.ok) {
    throw new AdminApprovalError(
      result.code === "NOT_APPROVED" ? "STALE" : "EXECUTION_FAILED",
      result.message,
      result.code === "NOT_APPROVED" ? 409 : 400
    );
  }

  await writeExecutorAudit({
    ctx,
    action: "undo_spent_adjustment",
    targetType: "spent_adjustment",
    targetId: application.id,
    detail: {
      decision: "undo",
      reviewAmount: application.reviewAmount,
      userId: application.userId,
    },
  });

  return { resultMeta: { status: result.status } };
}

async function executeSpentImport(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = spentImportExecutePayloadSchema.parse(ctx.payload);
  // 预览令牌由申请人会话签发：审批由 owner 完成，但导入仍必须以申请人身份校验令牌。
  const verified = verifyImportPreviewToken(payload.previewToken, ctx.requester.id);
  if (!verified.ok) {
    throw new AdminApprovalError(
      verified.code,
      verified.message,
      verified.code === "TOKEN_EXPIRED" ? 410 : 400
    );
  }

  const { fileName, fileHash, rows } = verified.payload;
  const selectedIndexes = payload.rowIndexes ? new Set(payload.rowIndexes) : null;
  const selectedRows = selectedIndexes
    ? rows.filter((row) => selectedIndexes.has(row.rowIndex))
    : rows;
  if (selectedIndexes && selectedRows.length !== selectedIndexes.size) {
    throw new AdminApprovalError("INVALID_ROW_INDEX", "审批申请包含不存在的导入行", 400);
  }
  if (selectedRows.some((row) => row.error || !row.phone || row.amount === null)) {
    throw new AdminApprovalError("INVALID_ROWS", "审批申请包含未通过预览校验的行", 400);
  }

  const resolvedRows: ExecuteRowInput[] = selectedRows.map((row) => ({
    phone: row.phone as string,
    amount: row.amount as number,
    channel: row.channel,
    orderNo: row.orderNo,
    purchasedAt: row.purchasedAt,
    note: row.note,
    rowIndex: row.rowIndex,
  }));
  const rejectedRows = rows
    .filter((row) => row.error)
    .map((row) => ({
      rowIndex: row.rowIndex,
      phone: row.phone,
      amount: row.amount,
      channel: row.channel,
      orderNo: row.orderNo,
      purchasedAt: row.purchasedAt,
      note: row.note,
      error: row.error as string,
    }));
  if (resolvedRows.length === 0) {
    throw new AdminApprovalError("NO_ROWS", "审批申请没有可导入的行", 400);
  }

  // 幂等：优先按审批 ID 精确复用；旧批次没有 approvalId 时回退到文件+原因匹配。
  // 避免同一文件不同行子集的另一个审批误复用旧批次。
  const existingSelect = {
    id: true,
    totalRows: true,
    successRows: true,
    duplicateRows: true,
    errorRows: true,
    totalAmount: true,
  } as const;
  const existingBatch =
    (await prisma.spentImportBatch.findFirst({
      where: { approvalId: ctx.approvalId, undoneAt: null, status: "COMPLETED" },
      select: existingSelect,
    })) ??
    (await prisma.spentImportBatch.findFirst({
      where: {
        approvalId: null,
        fileHash,
        reason: payload.reason,
        adminId: ctx.requester.id,
        undoneAt: null,
        status: "COMPLETED",
      },
      select: existingSelect,
    }));
  if (existingBatch) {
    return {
      resultMeta: {
        batchId: existingBatch.id,
        totalRows: existingBatch.totalRows,
        successRows: existingBatch.successRows,
        duplicateRows: existingBatch.duplicateRows,
        errorRows: existingBatch.errorRows,
        totalAmount: existingBatch.totalAmount,
        idempotent: true,
      },
    };
  }

  const result = await executeImportBatch({
    rows: resolvedRows,
    rejectedRows,
    fileName,
    fileHash,
    reason: payload.reason,
    adminId: ctx.requester.id,
    approvalId: ctx.approvalId,
  });

  await writeExecutorAudit({
    ctx,
    action: "import_spent_records",
    targetType: "spent_import",
    targetId: result.batchId,
    detail: {
      fileName,
      fileHash,
      rowCount: resolvedRows.length,
      reason: payload.reason,
      totalRows: result.totalRows,
      successRows: result.successRows,
      duplicateRows: result.duplicateRows,
      errorRows: result.errorRows,
      totalAmount: result.totalAmount,
    },
  });

  return {
    resultMeta: {
      batchId: result.batchId,
      totalRows: result.totalRows,
      successRows: result.successRows,
      duplicateRows: result.duplicateRows,
      errorRows: result.errorRows,
      totalAmount: result.totalAmount,
    },
  };
}

async function executeSpentImportUndo(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = spentImportUndoPayloadSchema.parse(ctx.payload);
  const batch = await prisma.spentImportBatch.findUnique({
    where: { id: payload.batchId },
    select: { id: true, fileName: true, status: true, undoneAt: true, successRows: true },
  });
  if (!batch) throw new AdminApprovalError("TARGET_NOT_FOUND", "导入批次不存在", 404);
  if (batch.undoneAt) throw new AdminApprovalError("STALE", "该批次已撤销", 409);
  if (batch.status === "PROCESSING") {
    throw new AdminApprovalError("STALE", "该批次仍在处理中，暂不可撤销", 409);
  }
  assertSnapshot(ctx, { status: batch.status });

  const result = await undoImportBatch(payload.batchId);
  if (!result.ok) {
    // 余额不足属于可修复的业务状态（补足后可重试），不能映射为不可重试的 STALE。
    throw new AdminApprovalError(
      result.code === "ALREADY_UNDONE" ? "STALE" : "EXECUTION_FAILED",
      result.message,
      409
    );
  }

  await writeExecutorAudit({
    ctx,
    action: "undo_spent_import",
    targetType: "spent_import",
    targetId: batch.id,
    targetLabel: batch.fileName,
    detail: {
      revertedRows: result.revertedRows,
      totalAmount: result.totalAmount,
      reason: payload.reason,
    },
  });

  return {
    resultMeta: { revertedRows: result.revertedRows, totalAmount: result.totalAmount },
  };
}

async function executeAdminDelete(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = adminDeletePayloadSchema.parse(ctx.payload);
  if (payload.adminId === ctx.requester.id) {
    throw new AdminApprovalError("SELF_DELETE", "不能申请删除自己的账号", 400);
  }

  const target = await prisma.admin.findUnique({
    where: { id: payload.adminId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      status: true,
      deletedAt: true,
    },
  });
  if (!target || target.deletedAt) {
    throw new AdminApprovalError("STALE", "管理员不存在或已删除", 409);
  }
  assertSnapshot(ctx, { role: target.role, status: target.status });

  const approver = await prisma.admin.findUnique({
    where: { id: ctx.approver.id },
    select: { id: true, role: true, permissions: true, status: true, deletedAt: true },
  });
  if (!approver || approver.status !== "ACTIVE" || approver.deletedAt) {
    throw new AdminApprovalError("APPROVER_INACTIVE", "审批人账号不可用", 409);
  }

  const result = await deleteAdminsSafely({
    actorId: approver.id,
    actorRole: approver.role,
    actorOverrides: approver.permissions ?? [],
    targetIds: [payload.adminId],
    reason: ctx.reason,
    onDeleted: async (tx) => {
      await writeExecutorAuditTx(tx, {
        ctx,
        action: "delete_admin",
        targetType: "admin",
        targetId: target.id,
        targetLabel: target.name || target.email,
        detail: {
          email: target.email,
          name: target.name,
          role: target.role,
        },
      });
    },
  });
  if (!result.ok) {
    throw new AdminApprovalError(result.code, result.message, result.status);
  }

  const deletedAdmin = result.deleted[0];
  const subsiteRevocations = deletedAdmin
    ? await revokeSubsiteAdminSessionsSafe(
        {
          id: deletedAdmin.id,
          email: deletedAdmin.email,
          name: deletedAdmin.name,
          role: deletedAdmin.role,
          permissionOverrides: deletedAdmin.permissionOverrides,
        },
        "AdminApproval:delete",
        {
          actor: {
            id: ctx.approver.id,
            email: ctx.approver.email ?? "",
            name: ctx.approver.name ?? "",
            role: ctx.approver.role,
          },
          reason: "admin_delete",
        }
      )
    : [];

  return { resultMeta: { deletedAdminId: target.id, subsiteRevocations } };
}

async function executeAdminStatus(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = adminStatusPayloadSchema.parse(ctx.payload);
  const target = await prisma.admin.findUnique({
    where: { id: payload.adminId, deletedAt: null },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      status: true,
      permissions: true,
    },
  });
  if (!target) throw new AdminApprovalError("TARGET_NOT_FOUND", "管理员不存在", 404);
  assertSnapshot(ctx, { role: target.role, status: target.status });
  if (target.status === payload.status) {
    throw new AdminApprovalError("STALE", "管理员状态已变化，申请已过期", 409);
  }

  const changed = await prisma.$transaction(async (tx) => {
    // 与 admin-safety / admins PUT 使用同一把锁，避免并发禁用导致零可用 owner
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nihplod_admin_owner_guard'))`;
    const current = await tx.admin.findUnique({
      where: { id: target.id, deletedAt: null },
      select: { role: true, status: true },
    });
    if (!current) throw new AdminApprovalError("NOT_FOUND", "管理员不存在", 404);
    if (current.status === payload.status) return false;
    if (
      current.role === "owner" &&
      current.status !== "DISABLED" &&
      payload.status === "DISABLED"
    ) {
      const ownerCount = await tx.admin.count({
        where: { role: "owner", status: "ACTIVE", deletedAt: null },
      });
      if (ownerCount < 2) {
        throw new AdminApprovalError(
          "LAST_OWNER",
          "禁用在职 owner 至少需要 2 名在职 owner，且操作后至少保留 1 名",
          409
        );
      }
    }
    await tx.admin.update({
      where: { id: target.id },
      data: { status: payload.status, tokenVersion: { increment: 1 } },
    });
    await writeExecutorAuditTx(tx, {
      ctx,
      action: "update_admin",
      targetType: "admin",
      targetId: target.id,
      targetLabel: target.name || target.email,
      detail: {
        previousStatus: target.status,
        newStatus: payload.status,
        sessionsRevoked: true,
      },
    });
    return true;
  });
  if (!changed) {
    throw new AdminApprovalError("STALE", "管理员状态已变化，申请已过期", 409);
  }

  const subsiteRevocations =
    payload.status === "DISABLED"
      ? await revokeSubsiteAdminSessionsSafe(
          {
            id: target.id,
            email: target.email,
            name: target.name ?? "",
            role: target.role,
            permissionOverrides: target.permissions ?? [],
          },
          "AdminApproval:status",
          {
            actor: {
              id: ctx.approver.id,
              email: ctx.approver.email ?? "",
              name: ctx.approver.name ?? "",
              role: ctx.approver.role,
            },
            reason: "admin_status_change",
          }
        )
      : [];

  return {
    resultMeta: {
      adminId: target.id,
      previousStatus: target.status,
      newStatus: payload.status,
      subsiteRevocations,
    },
  };
}

async function executeUserStatus(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = userStatusPayloadSchema.parse(ctx.payload);
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, phone: true, status: true },
  });
  if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
  if (user.status === "DELETED") {
    throw new AdminApprovalError("TARGET_DELETED", "已注销用户不可修改状态", 409);
  }
  assertSnapshot(ctx, { status: user.status });
  if (user.status === payload.status) {
    throw new AdminApprovalError("STALE", "用户状态已变化，申请已过期", 409);
  }

  const result = await changeUserStatus({
    userId: user.id,
    expectedStatus: user.status,
    newStatus: payload.status,
  });
  if (!result.changed) {
    throw new AdminApprovalError("STALE", "用户状态已变化，请重新发起", 409);
  }

  await enqueueSecurityActionNotification({
    userId: user.id,
    phone: user.phone,
    action:
      payload.status === "ACTIVE"
        ? "账号已恢复正常"
        : payload.status === "SUSPENDED"
          ? "账号已被冻结"
          : "账号已被封禁",
    reference: `status-approval:${ctx.approvalId}`,
  }).catch(() => undefined);

  await writeExecutorAudit({
    ctx,
    action: "user_status_change",
    targetType: "user",
    targetId: user.id,
    targetLabel: maskPhone(user.phone),
    detail: {
      previousStatus: user.status,
      newStatus: payload.status,
      phone: maskPhone(user.phone),
    },
  });

  await recordSsoEvent({
    event: "status_change",
    userId: user.id,
    success: true,
    detail: {
      action:
        payload.status === "ACTIVE"
          ? "user_unbanned"
          : payload.status === "SUSPENDED"
            ? "user_suspended"
            : "user_banned",
      previousStatus: user.status,
      newStatus: payload.status,
      adminId: ctx.approver.id,
      approvalId: ctx.approvalId,
      requesterId: ctx.requester.id,
    },
  });

  return { resultMeta: { previousStatus: user.status, newStatus: payload.status } };
}

async function executeUserDelete(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = userDeletePayloadSchema.parse(ctx.payload);
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, phone: true, status: true },
  });
  if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
  if (user.status === "DELETED") {
    throw new AdminApprovalError("STALE", "该用户已注销", 409);
  }
  const now = new Date();
  // 行锁内完成“读取状态 + 校验快照 + 重置申请”，防止用户/客服在
  // 审批执行的最后一步撤回后又被旧审批覆盖为 PENDING。
  const deletionRequest = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "AccountDeletionRequest" WHERE "userId" = ${user.id} FOR UPDATE
    `;
    const existingStatus = locked[0]?.status ?? null;
    assertSnapshot(ctx, {
      status: user.status,
      deletionRequestStatus: existingStatus,
    });
    if (
      existingStatus === DELETION_STATUS.CANCELLED ||
      existingStatus === DELETION_STATUS.COMPLETED
    ) {
      throw new AdminApprovalError("STALE", "注销申请状态已变化，请刷新后重新发起", 409);
    }
    if (existingStatus === DELETION_STATUS.RUNNING) {
      const freshRunning = await tx.accountDeletionRequest.findUnique({
        where: { userId: user.id },
        select: { lockedAt: true },
      });
      if (
        !freshRunning?.lockedAt ||
        freshRunning.lockedAt.getTime() > now.getTime() - DELETION_LEASE_MS
      ) {
        throw new AdminApprovalError("DELETION_IN_PROGRESS", "该用户注销正在执行中", 409);
      }
    }

    return tx.accountDeletionRequest.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        reason: "管理端删除（审批流）",
        phoneHash: hashIdentifier(user.phone),
        scheduledAt: now,
      },
      update: {
        status: DELETION_STATUS.PENDING,
        reason: "管理端删除（审批流）",
        phoneHash: hashIdentifier(user.phone),
        requestedAt: now,
        scheduledAt: now,
        cancelledAt: null,
        completedAt: null,
        attempts: 0,
        lastError: null,
        lockedAt: null,
        leaseToken: null,
      },
    });
  });

  const result = await executeAccountDeletion(deletionRequest.id, {
    notifyUser: false,
    source: "approval",
    auditActor: {
      id: ctx.approver.id,
      email: ctx.approver.email,
      name: ctx.approver.name,
      role: ctx.approver.role,
    },
  });
  if (result === "skipped") {
    // skipped 可能表示另一 worker 已完成注销，也可能表示申请被撤回。
    // 只有确认用户已 DELETED 才视为幂等成功，否则按失败处理。
    const latest = await prisma.user.findUnique({
      where: { id: user.id },
      select: { status: true },
    });
    if (latest?.status !== "DELETED") {
      throw new AdminApprovalError("DELETION_IN_PROGRESS", "注销申请状态已变化，请刷新后处理", 409);
    }
  } else if (result !== "completed") {
    throw new AdminApprovalError("DELETION_FAILED", "注销执行失败，申请已转入人工队列", 502);
  }

  await writeExecutorAudit({
    ctx,
    action: "user_deleted",
    targetType: "user",
    targetId: user.id,
    targetLabel: maskPhone(user.phone),
    detail: {
      previousStatus: user.status,
      requestId: deletionRequest.id,
      phone: maskPhone(user.phone),
    },
  });

  await recordSsoEvent({
    event: "status_change",
    userId: user.id,
    success: true,
    detail: {
      action: "user_deleted",
      previousStatus: user.status,
      newStatus: "DELETED",
      adminId: ctx.approver.id,
      approvalId: ctx.approvalId,
      requesterId: ctx.requester.id,
    },
  });

  return { resultMeta: { requestId: deletionRequest.id } };
}

async function executeUserPhoneChange(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = userPhoneChangePayloadSchema.parse(ctx.payload);
  try {
    const result = await changeUserPhoneByAdmin({
      ...payload,
      reason: ctx.reason,
      actor: {
        ...ctx.approver,
        email: ctx.approver.email ?? "",
        name: ctx.approver.name ?? "",
      },
      approvalId: ctx.approvalId,
    });
    await recordSsoEvent({
      event: "status_change",
      userId: payload.userId,
      success: true,
      detail: {
        action: "admin_phone_change",
        adminId: ctx.approver.id,
        approvalId: ctx.approvalId,
        requesterId: ctx.requester.id,
      },
    });
    return {
      resultMeta: {
        userId: result.userId,
        newPhone: maskPhone(result.phone),
        sessionsRevoked: result.sessionsRevoked,
      },
    };
  } catch (error) {
    if (error instanceof AccountSecurityError) {
      throw new AdminApprovalError(error.code, error.message, error.status);
    }
    throw error;
  }
}

async function executeUserAccountsMerge(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  const payload = userAccountMergePayloadSchema.parse(ctx.payload);
  try {
    const result = await mergeUserAccounts({
      ...payload,
      reason: ctx.reason,
      actor: {
        ...ctx.approver,
        email: ctx.approver.email ?? "",
        name: ctx.approver.name ?? "",
      },
      operationId: ctx.approvalId,
      approvalId: ctx.approvalId,
    });
    await recordSsoEvent({
      event: "status_change",
      userId: payload.targetUserId,
      success: true,
      detail: {
        action: "user_accounts_merge",
        sourceUserId: payload.sourceUserId,
        adminId: ctx.approver.id,
        approvalId: ctx.approvalId,
        requesterId: ctx.requester.id,
      },
    });
    return { resultMeta: result };
  } catch (error) {
    if (error instanceof AccountSecurityError) {
      throw new AdminApprovalError(error.code, error.message, error.status);
    }
    throw error;
  }
}

async function executeTotpRecovery(ctx: ApprovalExecutorContext): Promise<ApprovalExecutorResult> {
  const payload = totpRecoveryPayloadSchema.parse(ctx.payload);
  if (payload.adminId === ctx.requester.id) {
    throw new AdminApprovalError("SELF_RECOVERY_FORBIDDEN", "不能为自己申请恢复码", 400);
  }

  const target = await prisma.admin.findUnique({
    where: { id: payload.adminId, deletedAt: null },
    select: {
      id: true,
      email: true,
      status: true,
      totpEnabled: true,
      totpResetRequired: true,
    },
  });
  if (!target) throw new AdminApprovalError("TARGET_NOT_FOUND", "管理员不存在", 404);
  if (target.status !== "ACTIVE") {
    throw new AdminApprovalError("TARGET_INACTIVE", "目标管理员不可用", 400);
  }
  if (!target.totpEnabled && !target.totpResetRequired) {
    throw new AdminApprovalError("TOTP_NOT_ENABLED", "目标管理员未启用 TOTP", 400);
  }
  assertSnapshot(ctx, {
    status: target.status,
    totpEnabled: target.totpEnabled,
    totpResetRequired: target.totpResetRequired,
  });

  const recovery = await prisma.$transaction(async (tx) => {
    const created = await createAdminTotpRecovery({
      adminId: target.id,
      createdBy: ctx.approver.id,
      reason: payload.reason,
      tx,
    });
    await writeExecutorAuditTx(tx, {
      ctx,
      action: "admin_totp_recovery_issued",
      targetType: "admin",
      targetId: target.id,
      targetLabel: target.email,
      detail: {
        targetEmail: target.email,
        reason: payload.reason,
        expiresInMinutes: 10,
      },
    });
    return created;
  });

  return {
    secret: recovery.code,
    resultMeta: {
      targetEmail: target.email,
      expiresAt: recovery.expiresAt.toISOString(),
    },
  };
}

export async function executeApprovalPolicy(
  ctx: ApprovalExecutorContext
): Promise<ApprovalExecutorResult> {
  switch (ctx.policyKey) {
    case "points.adjust":
      return executePointsAdjust(ctx);
    case "redemption.cancel":
      return executeRedemptionCancel(ctx);
    case "redemption.refund":
      return executeRedemptionRefund(ctx);
    case "spent.review.approve":
      return executeSpentReviewApprove(ctx);
    case "spent.review.undo":
      return executeSpentReviewUndo(ctx);
    case "spent.import.execute":
      return executeSpentImport(ctx);
    case "spent.import.undo":
      return executeSpentImportUndo(ctx);
    case "admin.delete":
      return executeAdminDelete(ctx);
    case "admin.status":
      return executeAdminStatus(ctx);
    case "user.status":
      return executeUserStatus(ctx);
    case "user.delete":
      return executeUserDelete(ctx);
    case "user.phone.change":
      return executeUserPhoneChange(ctx);
    case "user.accounts.merge":
      return executeUserAccountsMerge(ctx);
    case "totp.recovery.issue":
      return executeTotpRecovery(ctx);
    default:
      throw new AdminApprovalError("UNKNOWN_POLICY", "不支持的审批操作", 400);
  }
}
