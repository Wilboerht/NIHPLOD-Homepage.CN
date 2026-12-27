import { createHash, randomUUID } from "crypto";
import type { AdminApprovalRequest, AdminApprovalStatus } from "@/generated/prisma/client";
import type { AdminUser } from "@/types/auth";
import { prisma } from "./prisma";
import type { Prisma } from "@/generated/prisma/client";
import { stableStringify } from "./audit-chain";
import { toInputJson } from "./prisma-json";
import { createAuditLog, createAuditLogStrict, createAuditLogTx } from "./audit";
import { hasAdminPermission } from "./admin-permissions";
import { requireFreshAdminTotp } from "./admin-totp";
import { notifyOperationalEvent, notifyWithCooldown } from "./alert-notify";
import { escapeWecomInline } from "./wecom";
import type { WecomEventKey } from "./wecom-events";
import { apiConsole } from "./logger";
import { maskPhone } from "./mask-phone";
import { buildApprovalSummary } from "./approval-summary";
import { SITE_URL } from "./site-url";
import { AdminApprovalError } from "./admin-approval-errors";
import {
  APPROVAL_EXPIRING_SOON_MS,
  APPROVAL_POLICIES,
  APPROVAL_TTL_MS,
  SPENT_REVIEW_CUMULATIVE_LIMITS,
  getApprovalPolicy,
  isPointsAdjustApprovalRequired,
  isRedemptionCancelApprovalRequired,
  isRedemptionRefundApprovalRequired,
  isSpentReviewApprovalRequired,
  type ApprovalPolicy,
  type ApprovalPolicyKey,
} from "./admin-approval-policy";
import { wouldExceedPointsDirectLimit, wouldExceedRefundDirectLimit } from "./admin-direct-limits";
import { getUtc8DayStart, getUtc8WeekStartMonday } from "./timezone";
import { executeApprovalPolicy, type ApprovalExecutorResult } from "./admin-approval-executors";
import { verifyImportPreviewToken } from "./spent-import";
import { AccountSecurityError, getPhoneChangePreflight } from "./admin-account-security";
import { getAccountMergePreflight } from "./admin-account-merge";

const EXECUTING_TIMEOUT_MS = 30 * 60 * 1000;
const EXECUTING_HEARTBEAT_MS = 60 * 1000;
/** 单个申请人最多同时挂起的审批数，防止刷单/刷通知 */
const MAX_PENDING_APPROVALS_PER_REQUESTER = 20;

export interface ApprovalTarget {
  targetType: string;
  targetId: string | null;
  targetLabel: string | null;
  targetSnapshot: Record<string, unknown>;
  approvalRequired: boolean;
}

export interface CreateApprovalRequestInput {
  admin: AdminUser;
  policyKey: string;
  payload: unknown;
  reason: string;
}

export interface ApprovalListOptions {
  status?: string;
  policyKey?: string;
  requesterSearch?: string;
  dateFrom?: Date;
  dateTo?: Date;
  expiringSoon?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ApprovalDecisionInput {
  admin: AdminUser;
  id: string;
  totpCode: string;
  note?: string;
}

export interface ApprovalExecutionOutcome {
  ok: boolean;
  status: string;
  error?: string;
  secret?: string;
  resultMeta?: Record<string, unknown>;
}

function hashPayload(payload: Record<string, unknown>): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

function userLabel(user: { nickname: string | null; phone: string }): string {
  return user.nickname || maskPhone(user.phone);
}

function approvalNotificationLink(approvalId: string): string {
  return `[前往审批中心](${SITE_URL}/admin/approvals?approval=${encodeURIComponent(approvalId)})`;
}

function notifyApprovalEvent(
  eventKey: WecomEventKey,
  dedupeKey: string,
  title: string,
  lines: string[]
): void {
  notifyOperationalEvent({
    eventKey,
    idempotencyKey: `approval:${dedupeKey}`,
    type: "admin",
    title,
    lines,
    ruleKey: `approval:${dedupeKey}`,
  });
}

/**
 * 审批决策类审计：写入失败时显式告警（createAuditLog 是 best-effort，不抛错）。
 * 审批单本身已落库，但审计链缺失属于安全事件，必须让 owner 看到。
 */
function handleApprovalAuditFailure(
  input: Parameters<typeof createAuditLog>[0],
  approvalId: string,
  error: unknown
): never {
  apiConsole.error("[AdminApproval] 审计写入失败:", input.action, approvalId, error);
  notifyApprovalEvent(
    "approval.audit_failed",
    `${approvalId}:audit-failed:${input.action}`,
    "审批审计写入失败",
    [`- 审批单：${approvalId}`, `- 动作：${input.action}`, "- 请核查审计链与业务执行结果"]
  );
  throw new AdminApprovalError(
    "AUDIT_UNAVAILABLE",
    "审计写入失败，已中止审批后续动作，请核查后重试",
    500
  );
}

/** 与审批状态变更同事务写审计：审计失败会回滚状态，避免“接口报错但状态已生效”。 */
async function writeApprovalAuditTx(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof createAuditLog>[0],
  approvalId: string
): Promise<void> {
  try {
    await createAuditLogTx(tx, input);
  } catch (error) {
    handleApprovalAuditFailure(input, approvalId, error);
  }
}

async function isSpentReviewCumulativeApprovalRequired(params: {
  userId: string;
  reviewerId: string;
  reviewAmount: number;
}): Promise<boolean> {
  if (typeof prisma.spentAdjustmentApplication.aggregate !== "function") return false;
  const now = new Date();
  const dayStart = getUtc8DayStart(now);
  const weekStart = getUtc8WeekStartMonday(now);
  const amount = params.reviewAmount;
  if (amount <= 0) return false;
  const [userDay, userWeek, reviewerDay] = await Promise.all([
    prisma.spentAdjustmentApplication.aggregate({
      where: { userId: params.userId, status: "APPROVED", reviewedAt: { gte: dayStart } },
      _sum: { reviewAmount: true },
    }),
    prisma.spentAdjustmentApplication.aggregate({
      where: { userId: params.userId, status: "APPROVED", reviewedAt: { gte: weekStart } },
      _sum: { reviewAmount: true },
    }),
    prisma.spentAdjustmentApplication.aggregate({
      where: {
        reviewedById: params.reviewerId,
        status: "APPROVED",
        reviewedAt: { gte: dayStart },
      },
      _sum: { reviewAmount: true },
    }),
  ]);
  return (
    (userDay._sum.reviewAmount ?? 0) + amount > SPENT_REVIEW_CUMULATIVE_LIMITS.userDaily ||
    (userWeek._sum.reviewAmount ?? 0) + amount > SPENT_REVIEW_CUMULATIVE_LIMITS.userWeekly ||
    (reviewerDay._sum.reviewAmount ?? 0) + amount > SPENT_REVIEW_CUMULATIVE_LIMITS.reviewerDaily
  );
}

async function resolveApprovalTarget(
  policy: ApprovalPolicy,
  payload: Record<string, unknown>,
  requester: Pick<AdminUser, "id" | "role">
): Promise<ApprovalTarget> {
  switch (policy.key) {
    case "points.adjust": {
      const userId = String(payload.userId);
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, nickname: true, phone: true, status: true },
      });
      if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
      if (user.status === "DELETED") {
        throw new AdminApprovalError("TARGET_DELETED", "已注销用户不可调整积分", 409);
      }
      return {
        targetType: "user",
        targetId: user.id,
        targetLabel: userLabel(user),
        targetSnapshot: { status: user.status },
        approvalRequired:
          isPointsAdjustApprovalRequired(Number(payload.amount)) ||
          (await wouldExceedPointsDirectLimit(requester.id, Number(payload.amount))),
      };
    }
    case "redemption.cancel": {
      const redemptionId = String(payload.redemptionId);
      const redemption = await prisma.pointRedemption.findUnique({
        where: { id: redemptionId },
        select: {
          id: true,
          userId: true,
          points: true,
          status: true,
          productName: true,
          user: { select: { nickname: true, phone: true } },
        },
      });
      if (!redemption) {
        throw new AdminApprovalError("TARGET_NOT_FOUND", "兑换记录不存在", 404);
      }
      if (redemption.status !== "PENDING") {
        throw new AdminApprovalError("TARGET_NOT_PENDING", "兑换记录已是处理状态", 409);
      }
      return {
        targetType: "point_redemption",
        targetId: redemption.id,
        targetLabel: `${redemption.productName} · ${userLabel(redemption.user)}`,
        targetSnapshot: { status: redemption.status, points: redemption.points },
        approvalRequired:
          isRedemptionCancelApprovalRequired(redemption.points) ||
          (await wouldExceedRefundDirectLimit(requester.id, redemption.points)),
      };
    }
    case "redemption.refund": {
      const redemptionId = String(payload.redemptionId);
      const redemption = await prisma.pointRedemption.findUnique({
        where: { id: redemptionId },
        select: {
          id: true,
          userId: true,
          points: true,
          status: true,
          productName: true,
          user: { select: { nickname: true, phone: true } },
        },
      });
      if (!redemption) {
        throw new AdminApprovalError("TARGET_NOT_FOUND", "兑换记录不存在", 404);
      }
      if (redemption.status !== "RETURNED") {
        throw new AdminApprovalError("TARGET_NOT_REFUNDABLE", "兑换记录不在待退款状态", 409);
      }
      return {
        targetType: "point_redemption",
        targetId: redemption.id,
        targetLabel: `${redemption.productName} · ${userLabel(redemption.user)}`,
        targetSnapshot: { status: redemption.status, points: redemption.points },
        approvalRequired:
          isRedemptionRefundApprovalRequired(redemption.points) ||
          (await wouldExceedRefundDirectLimit(requester.id, redemption.points)),
      };
    }
    case "spent.review.approve":
    case "spent.review.undo": {
      const applicationId = String(payload.applicationId);
      const application = await prisma.spentAdjustmentApplication.findUnique({
        where: { id: applicationId },
        select: {
          id: true,
          userId: true,
          status: true,
          amountClaimed: true,
          reviewAmount: true,
          createdByAdminId: true,
          user: { select: { nickname: true, phone: true } },
        },
      });
      if (!application) {
        throw new AdminApprovalError("TARGET_NOT_FOUND", "消费补录不存在", 404);
      }
      if (policy.key === "spent.review.approve" && application.status !== "PENDING") {
        throw new AdminApprovalError("TARGET_NOT_PENDING", "消费补录已处理", 409);
      }
      if (policy.key === "spent.review.undo" && application.status !== "APPROVED") {
        throw new AdminApprovalError("TARGET_NOT_APPROVED", "仅已通过的消费补录可撤销", 409);
      }
      if (
        policy.key === "spent.review.approve" &&
        application.createdByAdminId &&
        application.createdByAdminId === requester.id
      ) {
        throw new AdminApprovalError(
          "SELF_REVIEW_FORBIDDEN",
          "不能通过审批审批自己代客提交的消费补录",
          403
        );
      }
      return {
        targetType: "spent_adjustment",
        targetId: application.id,
        targetLabel: userLabel(application.user),
        targetSnapshot: {
          status: application.status,
          amountClaimed: application.amountClaimed,
          reviewAmount: application.reviewAmount,
          createdByAdminId: application.createdByAdminId,
        },
        approvalRequired:
          policy.key === "spent.review.undo" ||
          isSpentReviewApprovalRequired(Number(payload.reviewAmount), application.amountClaimed) ||
          (await isSpentReviewCumulativeApprovalRequired({
            userId: application.userId,
            reviewerId: requester.id,
            reviewAmount: Number(payload.reviewAmount),
          })),
      };
    }
    case "spent.import.execute": {
      const previewToken = String(payload.previewToken);
      const verified = verifyImportPreviewToken(previewToken, requester.id);
      if (!verified.ok) {
        throw new AdminApprovalError(
          verified.code,
          verified.message,
          verified.code === "TOKEN_EXPIRED" ? 410 : 400
        );
      }
      const rows = verified.payload.rows;
      const selectedIndexes = Array.isArray(payload.rowIndexes)
        ? new Set(payload.rowIndexes as number[])
        : null;
      const selectedRows = selectedIndexes
        ? rows.filter((row) => selectedIndexes.has(row.rowIndex))
        : rows;
      // 与执行器口径一致：只有“无错误、有手机号且有金额”的行会被入账
      const okRows = selectedRows.filter(
        (row) => !row.error && Boolean(row.phone) && row.amount !== null
      );
      const totalAmount = okRows.reduce((sum, row) => sum + (row.amount ?? 0), 0);
      return {
        targetType: "spent_import",
        targetId: null,
        targetLabel: verified.payload.fileName,
        targetSnapshot: {
          fileHash: verified.payload.fileHash,
          rowCount: rows.length,
          selectedCount: selectedRows.length,
          okCount: okRows.length,
          errorCount: selectedRows.length - okRows.length,
          totalAmount,
          previewExpiresAt: new Date(verified.payload.exp).toISOString(),
        },
        approvalRequired: true,
      };
    }
    case "spent.import.undo": {
      const batchId = String(payload.batchId);
      const batch = await prisma.spentImportBatch.findUnique({
        where: { id: batchId },
        select: {
          id: true,
          fileName: true,
          status: true,
          undoneAt: true,
          totalRows: true,
          successRows: true,
          totalAmount: true,
        },
      });
      if (!batch) {
        throw new AdminApprovalError("TARGET_NOT_FOUND", "导入批次不存在", 404);
      }
      if (batch.undoneAt) {
        throw new AdminApprovalError("ALREADY_UNDONE", "该批次已撤销", 409);
      }
      if (batch.status === "PROCESSING") {
        throw new AdminApprovalError("TARGET_NOT_COMPLETED", "该批次仍在处理中，暂不可撤销", 409);
      }
      return {
        targetType: "spent_import",
        targetId: batch.id,
        targetLabel: batch.fileName,
        targetSnapshot: {
          status: batch.status,
          totalRows: batch.totalRows,
          successRows: batch.successRows,
          totalAmount: batch.totalAmount,
        },
        approvalRequired: true,
      };
    }
    case "admin.delete": {
      const adminId = String(payload.adminId);
      const target = await prisma.admin.findUnique({
        where: { id: adminId },
        select: { id: true, name: true, email: true, role: true, status: true, deletedAt: true },
      });
      if (!target || target.deletedAt) {
        throw new AdminApprovalError("TARGET_NOT_FOUND", "管理员不存在", 404);
      }
      if (target.id === requester.id) {
        throw new AdminApprovalError("SELF_DELETE", "不能申请删除自己的账号", 400);
      }
      if (requester.role !== "owner" && target.role === "owner") {
        throw new AdminApprovalError(
          "FORBIDDEN",
          "非 super admin 不能发起删除 super admin 账号的申请",
          403
        );
      }
      if (target.role === "owner") {
        // 申请人不能自批、目标本人也不能审批：owner 目标的高风险审批至少需要 3 名可用 owner
        const activeOwners = await prisma.admin.count({
          where: { role: "owner", status: "ACTIVE", deletedAt: null },
        });
        if (activeOwners < 3) {
          throw new AdminApprovalError(
            "INSUFFICIENT_OWNERS",
            "删除 super admin 至少需要 3 名可用 owner（申请人、目标、审批人各一名）",
            400
          );
        }
      }
      return {
        targetType: "admin",
        targetId: target.id,
        targetLabel: target.name || target.email,
        targetSnapshot: { role: target.role, status: target.status },
        approvalRequired: true,
      };
    }
    case "admin.status": {
      const adminId = String(payload.adminId);
      const target = await prisma.admin.findUnique({
        where: { id: adminId, deletedAt: null },
        select: { id: true, name: true, email: true, role: true, status: true },
      });
      if (!target) throw new AdminApprovalError("TARGET_NOT_FOUND", "管理员不存在", 404);
      if (target.id === requester.id) {
        throw new AdminApprovalError("SELF_STATUS_FORBIDDEN", "不能申请修改自己的账号状态", 400);
      }
      if (requester.role !== "owner" && target.role === "owner") {
        throw new AdminApprovalError(
          "FORBIDDEN",
          "非 super admin 不能发起修改 super admin 状态的申请",
          403
        );
      }
      if (target.role === "owner") {
        const activeOwners = await prisma.admin.count({
          where: { role: "owner", status: "ACTIVE", deletedAt: null },
        });
        if (activeOwners < 3) {
          throw new AdminApprovalError(
            "INSUFFICIENT_OWNERS",
            "修改 super admin 状态至少需要 3 名可用 owner（申请人、目标、审批人各一名）",
            400
          );
        }
      }
      if (target.status === String(payload.status)) {
        throw new AdminApprovalError("NO_CHANGE", "管理员状态未变化", 400);
      }
      return {
        targetType: "admin",
        targetId: target.id,
        targetLabel: target.name || target.email,
        targetSnapshot: { role: target.role, status: target.status },
        approvalRequired: true,
      };
    }
    case "user.status": {
      const userId = String(payload.userId);
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, nickname: true, phone: true, status: true },
      });
      if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
      if (user.status === "DELETED") {
        throw new AdminApprovalError("TARGET_DELETED", "已注销用户不可修改状态", 409);
      }
      if (user.status === String(payload.status)) {
        throw new AdminApprovalError("NO_CHANGE", "用户状态未变化", 400);
      }
      return {
        targetType: "user",
        targetId: user.id,
        targetLabel: userLabel(user),
        targetSnapshot: { status: user.status },
        approvalRequired: true,
      };
    }
    case "user.delete": {
      const userId = String(payload.userId);
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, nickname: true, phone: true, status: true },
      });
      if (!user) throw new AdminApprovalError("TARGET_NOT_FOUND", "用户不存在", 404);
      if (user.status === "DELETED") {
        throw new AdminApprovalError("TARGET_DELETED", "该用户已注销", 409);
      }
      const deletionRequest = await prisma.accountDeletionRequest.findUnique({
        where: { userId: user.id },
        select: { status: true },
      });
      return {
        targetType: "user",
        targetId: user.id,
        targetLabel: userLabel(user),
        targetSnapshot: {
          status: user.status,
          deletionRequestStatus: deletionRequest?.status ?? null,
        },
        approvalRequired: true,
      };
    }
    case "user.phone.change": {
      try {
        const preflight = await getPhoneChangePreflight(
          String(payload.userId),
          String(payload.newPhone)
        );
        if (preflight.currentPhoneHash !== String(payload.expectedPhoneHash)) {
          throw new AdminApprovalError("STALE", "手机号快照不一致，请重新预检", 409);
        }
        if (!preflight.available) {
          throw new AdminApprovalError(
            "PHONE_OCCUPIED",
            "新手机号已绑定其他账户，请先处理账户合并或原账户换绑",
            409
          );
        }
        return {
          targetType: "user",
          targetId: preflight.userId,
          targetLabel: preflight.currentPhone,
          targetSnapshot: {
            status: preflight.status,
            phoneHash: preflight.currentPhoneHash,
            newPhone: preflight.newPhone,
          },
          approvalRequired: true,
        };
      } catch (error) {
        if (error instanceof AccountSecurityError) {
          throw new AdminApprovalError(error.code, error.message, error.status);
        }
        throw error;
      }
    }
    case "user.accounts.merge": {
      try {
        const preflight = await getAccountMergePreflight(
          String(payload.sourceUserId),
          String(payload.targetUserId)
        );
        if (
          preflight.source.updatedAt !== String(payload.expectedSourceUpdatedAt) ||
          preflight.target.updatedAt !== String(payload.expectedTargetUpdatedAt)
        ) {
          throw new AdminApprovalError("STALE", "账户快照不一致，请重新预检", 409);
        }
        if (!preflight.canMerge) {
          throw new AdminApprovalError(
            "MERGE_CONFLICT",
            preflight.conflicts[0]?.message || "账户存在合并冲突",
            409
          );
        }
        return {
          targetType: "user",
          targetId: preflight.target.id,
          targetLabel: `${preflight.source.nickname || preflight.source.phone} → ${preflight.target.nickname || preflight.target.phone}`,
          targetSnapshot: {
            sourceUserId: preflight.source.id,
            sourceStatus: preflight.source.status,
            targetStatus: preflight.target.status,
            sourceUpdatedAt: preflight.source.updatedAt,
            targetUpdatedAt: preflight.target.updatedAt,
            pointsAfter: preflight.preview.pointsAfter,
            totalSpentAfter: preflight.preview.spentAfter,
          },
          approvalRequired: true,
        };
      } catch (error) {
        if (error instanceof AccountSecurityError) {
          throw new AdminApprovalError(error.code, error.message, error.status);
        }
        throw error;
      }
    }
    case "totp.recovery.issue": {
      const adminId = String(payload.adminId);
      const target = await prisma.admin.findUnique({
        where: { id: adminId, deletedAt: null },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          totpEnabled: true,
          totpResetRequired: true,
        },
      });
      if (!target) throw new AdminApprovalError("TARGET_NOT_FOUND", "管理员不存在", 404);
      if (target.status !== "ACTIVE") {
        throw new AdminApprovalError("TARGET_INACTIVE", "目标管理员不可用", 400);
      }
      if (target.id === requester.id) {
        throw new AdminApprovalError("SELF_RECOVERY_FORBIDDEN", "不能为自己申请恢复码", 400);
      }
      if (requester.role !== "owner" && target.role === "owner") {
        throw new AdminApprovalError(
          "FORBIDDEN",
          "非 super admin 不能发起针对 super admin 的恢复码申请",
          403
        );
      }
      if (target.role === "owner") {
        // 恢复码只能由审批人交付目标本人，申请人/目标均不能审批：至少需要 3 名可用 owner
        const activeOwners = await prisma.admin.count({
          where: { role: "owner", status: "ACTIVE", deletedAt: null },
        });
        if (activeOwners < 3) {
          throw new AdminApprovalError(
            "INSUFFICIENT_OWNERS",
            "为 super admin 签发恢复码至少需要 3 名可用 owner（申请人、目标、审批人各一名）",
            400
          );
        }
      }
      if (!target.totpEnabled && !target.totpResetRequired) {
        throw new AdminApprovalError("TOTP_NOT_ENABLED", "目标管理员未启用 TOTP", 400);
      }
      return {
        targetType: "admin",
        targetId: target.id,
        targetLabel: target.name || target.email,
        targetSnapshot: {
          status: target.status,
          totpEnabled: target.totpEnabled,
          totpResetRequired: target.totpResetRequired,
        },
        approvalRequired: true,
      };
    }
    default:
      throw new AdminApprovalError("UNKNOWN_POLICY", "不支持的审批操作", 400);
  }
}

const APPROVAL_PHONE_KEYS = new Set(["phone", "newPhone", "oldPhone", "mobile", "userPhone"]);

function maskApprovalPhoneFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskApprovalPhoneFields);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, fieldValue] of Object.entries(value as Record<string, unknown>)) {
    if (
      APPROVAL_PHONE_KEYS.has(key) &&
      typeof fieldValue === "string" &&
      fieldValue.trim().length > 0
    ) {
      result[key] = maskPhone(fieldValue);
    } else {
      result[key] = maskApprovalPhoneFields(fieldValue);
    }
  }
  return result;
}

function summarizeApprovalPayload(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const clone = { ...(payload as Record<string, unknown>) };
  // 导入预览令牌可能很大，列表/详情响应只返回占位符，避免接口被打爆或泄露内部密文
  if (typeof clone.previewToken === "string") {
    clone.previewToken = "[导入列表已隐藏，请到详情查看]";
  }
  return maskApprovalPhoneFields(clone) as Record<string, unknown>;
}

type ApprovalSummarySource = Omit<AdminApprovalRequest, "payload"> & {
  payload?: AdminApprovalRequest["payload"] | null;
};

/**
 * 审批详情/列表统一对外 DTO。
 * 禁止把 Prisma 原始记录直接返回给客户端：会泄露执行租约（leaseToken/heartbeatAt）
 * 并原样下发导入预览密文（最大 2MB）。
 */
export function approvalSummary(request: ApprovalSummarySource) {
  return {
    id: request.id,
    policyKey: request.policyKey,
    action: request.action,
    executionMode: request.executionMode,
    targetType: request.targetType,
    targetId: request.targetId,
    targetLabel: request.targetLabel,
    targetSnapshot: maskApprovalPhoneFields(request.targetSnapshot),
    payload: request.payload ? summarizeApprovalPayload(request.payload) : null,
    reason: request.reason,
    requesterId: request.requesterId,
    requesterEmail: request.requesterEmail,
    requesterName: request.requesterName,
    requesterRole: request.requesterRole,
    status: request.status,
    approverId: request.approverId,
    approverEmail: request.approverEmail,
    approverName: request.approverName,
    approvedAt: request.approvedAt?.toISOString() ?? null,
    approvalTotpVerifiedAt: request.approvalTotpVerifiedAt?.toISOString() ?? null,
    decisionNote: request.decisionNote,
    executionResult: request.executionResult,
    executedAt: request.executedAt?.toISOString() ?? null,
    error: request.error,
    expiresAt: request.expiresAt.toISOString(),
    createdAt: request.createdAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
  };
}

export async function createApprovalRequest(input: CreateApprovalRequestInput) {
  const policy = getApprovalPolicy(input.policyKey);
  if (!policy) throw new AdminApprovalError("UNKNOWN_POLICY", "不支持的审批操作", 400);
  if (!hasAdminPermission(input.admin, "approvals:request")) {
    throw new AdminApprovalError("FORBIDDEN", "无权发起审批申请", 403);
  }
  const ownerRequestablePolicies = new Set(["totp.recovery.issue", "admin.delete"]);
  if (input.admin.role === "owner" && !ownerRequestablePolicies.has(policy.key)) {
    throw new AdminApprovalError("OWNER_DIRECT_EXECUTION", "owner 可直接执行该操作", 400);
  }
  if (!hasAdminPermission(input.admin, policy.requestPermission)) {
    throw new AdminApprovalError("FORBIDDEN", "无权发起该审批申请", 403);
  }

  const parsed = policy.payloadSchema.safeParse(input.payload);
  if (!parsed.success) {
    throw new AdminApprovalError(
      "INVALID_PARAMS",
      parsed.error.issues[0]?.message || "审批参数错误",
      400
    );
  }
  const payload = JSON.parse(JSON.stringify(parsed.data)) as Record<string, unknown>;
  const target = await resolveApprovalTarget(policy, payload, input.admin);

  // 单人审批下，owner 需要看到“申请人是否原本就能执行该动作”。
  // 管理面操作已在 requestPermission 收紧；业务面操作保留读权限发起，
  // 但把权限快照写入 targetSnapshot 供审批页显式提示。
  const requesterPermissionSnapshot = {
    role: input.admin.role,
    requestPermission: policy.requestPermission,
    actionPermission: policy.actionPermission,
    hadActionPermission: hasAdminPermission(input.admin, policy.actionPermission),
  };
  const targetSnapshot = {
    ...target.targetSnapshot,
    requesterPermission: requesterPermissionSnapshot,
  };

  if (!target.approvalRequired) {
    // 未达阈值不代表申请人有直接执行权限（如仅有 users:read 的申请人）
    const canDirectExecute = hasAdminPermission(input.admin, policy.actionPermission);
    throw new AdminApprovalError(
      "APPROVAL_NOT_REQUIRED",
      canDirectExecute
        ? "该操作未达到审批条件，可直接执行"
        : "该操作未达到审批阈值，且你没有直接执行权限，请联系 owner 或调整参数后重新提交",
      400
    );
  }

  const reason = input.reason.trim();
  if (reason.length < 5) {
    throw new AdminApprovalError("INVALID_REASON", "请填写至少 5 个字符的申请原因", 400);
  }

  const pendingCount = await prisma.adminApprovalRequest.count({
    where: {
      requesterId: input.admin.id,
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
  });
  if (pendingCount >= MAX_PENDING_APPROVALS_PER_REQUESTER) {
    throw new AdminApprovalError(
      "TOO_MANY_PENDING",
      "待审批申请过多，请先等待处理或撤回已有申请",
      429
    );
  }

  const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);
  const payloadHash = hashPayload(payload);
  // 去重必须覆盖“所有申请人”，且必须与创建在同一把 advisory lock 内完成：
  // 否则两名管理员（或同一管理员并发双击）可以各创建一条相同申请，
  // owner 分别批准后资金类操作（尤其是积分调整）会被执行两次。
  const dedupeKey = `${policy.key}:${target.targetId ?? ""}:${payloadHash}`;
  const request = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`approval-create:${dedupeKey}`}))`;

    const duplicate = await tx.adminApprovalRequest.findFirst({
      where: {
        policyKey: policy.key,
        targetId: target.targetId,
        payloadHash,
        status: "PENDING",
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new AdminApprovalError("DUPLICATE_REQUEST", "已有相同的待审批申请", 409);
    }

    // 积分调整额外按“目标 + 金额”聚合去重：备注不同会改变 payloadHash，
    // 仅靠上面的 hash 去重仍可拆成两笔先后执行，导致重复加/扣分。
    if (policy.key === "points.adjust" && target.targetId) {
      const amount = (payload as { amount?: unknown }).amount;
      if (typeof amount === "number") {
        // 不同备注会改变 payloadHash，因此必须再按「目标 + 金额」加锁，
        // 否则两个并发申请会各自跳过下面的活跃申请检查并重复创建。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`approval-points:${target.targetId}:${amount}`}))`;
        const active =
          (await tx.adminApprovalRequest.findMany({
            where: {
              policyKey: policy.key,
              targetId: target.targetId,
              status: { in: ["PENDING", "APPROVED", "EXECUTING", "EXECUTION_FAILED"] },
              expiresAt: { gt: new Date() },
            },
            select: { payload: true, status: true },
          })) ?? [];
        const conflict = active.find(
          (item) =>
            typeof (item.payload as { amount?: unknown })?.amount === "number" &&
            (item.payload as { amount: number }).amount === amount
        );
        if (conflict) {
          throw new AdminApprovalError(
            "DUPLICATE_REQUEST",
            "该用户已有相同金额的待处理积分调整申请",
            409
          );
        }
      }
    }

    const created = await tx.adminApprovalRequest.create({
      data: {
        policyKey: policy.key,
        action: policy.action,
        executionMode: policy.executionMode,
        targetType: target.targetType,
        targetId: target.targetId,
        targetLabel: target.targetLabel,
        targetSnapshot: toInputJson(targetSnapshot),
        payload: toInputJson(payload)!,
        payloadHash,
        reason,
        requesterId: input.admin.id,
        requesterEmail: input.admin.email,
        requesterName: input.admin.name,
        requesterRole: input.admin.role,
        expiresAt,
      },
    });
    await createAuditLogTx(tx, {
      action: "admin_approval_requested",
      targetType: "system",
      targetId: created.id,
      targetLabel: policy.label,
      detail: {
        approvalId: created.id,
        policyKey: policy.key,
        action: policy.action,
        executionMode: policy.executionMode,
        targetType: target.targetType,
        targetId: target.targetId,
        targetLabel: target.targetLabel,
        payloadHash,
        reason,
        requesterId: input.admin.id,
        requesterPermission: requesterPermissionSnapshot,
        expiresAt: expiresAt.toISOString(),
      },
      actorType: "ADMIN",
      actorEmail: input.admin.email,
      actorName: input.admin.name,
      actorRole: input.admin.role,
      authMethod: "session",
      sessionJti: input.admin.jti ?? null,
      adminId: input.admin.id,
    });
    return created;
  });

  const summary = buildApprovalSummary({
    policyKey: policy.key,
    payload,
    targetSnapshot,
    targetLabel: target.targetLabel,
  });
  // 通用行已展示“对象/原因”，避免摘要块重复；其余业务字段（金额/状态/行数等）补充给 owner
  const duplicatedLabels = new Set([
    "用户",
    "目标管理员",
    "兑换记录",
    "文件",
    "批次",
    "调整原因",
    "导入原因",
    "撤销原因",
    "恢复原因",
  ]);
  notifyApprovalEvent("approval.requested", `${request.id}:created`, "新的 Owner 审批申请", [
    `- 操作：${policy.label}`,
    `- 审批单：${request.id}`,
    `- 申请人：${escapeWecomInline(input.admin.name || input.admin.email)}（${escapeWecomInline(input.admin.role)}）`,
    `- 对象：${escapeWecomInline(target.targetLabel ?? target.targetId ?? "-")}`,
    ...summary.fields
      .filter((field) => !duplicatedLabels.has(field.label))
      .map((field) => `- ${field.label}：${escapeWecomInline(field.value)}`),
    ...summary.riskNotes.map((note) => `- 风险：${escapeWecomInline(note)}`),
    `- 原因：${escapeWecomInline(reason)}`,
    `- 过期：${expiresAt.toISOString()}`,
    approvalNotificationLink(request.id),
  ]);

  return approvalSummary(request);
}

export async function listApprovalRequests(admin: AdminUser, options: ApprovalListOptions = {}) {
  const isReviewer = admin.role === "owner" || hasAdminPermission(admin, "approvals:review");
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
  const now = new Date();
  const expiringBefore = new Date(now.getTime() + APPROVAL_EXPIRING_SOON_MS);

  const baseWhere: Prisma.AdminApprovalRequestWhereInput = {
    ...(isReviewer ? {} : { requesterId: admin.id }),
    ...(options.policyKey ? { policyKey: options.policyKey } : {}),
  };
  if (options.requesterSearch) {
    baseWhere.OR = [
      { requesterId: { equals: options.requesterSearch } },
      { requesterEmail: { contains: options.requesterSearch, mode: "insensitive" } },
      { requesterName: { contains: options.requesterSearch, mode: "insensitive" } },
    ];
  }
  if (options.dateFrom || options.dateTo) {
    baseWhere.createdAt = {
      ...(options.dateFrom ? { gte: options.dateFrom } : {}),
      ...(options.dateTo ? { lte: options.dateTo } : {}),
    };
  }
  if (options.expiringSoon) {
    baseWhere.status = "PENDING";
    baseWhere.expiresAt = { gt: now, lte: expiringBefore };
  }
  const where: Prisma.AdminApprovalRequestWhereInput = {
    ...baseWhere,
    ...(options.status ? { status: options.status as AdminApprovalStatus } : {}),
  };
  // 不展示“已过期但尚未被 cron 标记”的 PENDING 申请（与侧边栏计数口径一致）。
  // AND 包裹避免覆盖 baseWhere 中按申请人搜索生成的 OR。
  if (!options.expiringSoon) {
    where.AND = [{ OR: [{ status: { not: "PENDING" } }, { expiresAt: { gt: now } }] }];
  }

  // 状态计数同样排除“已过期但未标记”的 PENDING；其他状态不受影响。
  const countsWhere: Prisma.AdminApprovalRequestWhereInput = options.expiringSoon
    ? baseWhere
    : {
        AND: [baseWhere, { OR: [{ status: { not: "PENDING" } }, { expiresAt: { gt: now } }] }],
      };

  const [items, total, statusCounts, expiringSoonCount] = await Promise.all([
    prisma.adminApprovalRequest.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      // 列表不读取完整 payload：spent.import.execute 的 previewToken 最大 2MB。
      omit: { payload: true },
    }),
    prisma.adminApprovalRequest.count({ where }),
    prisma.adminApprovalRequest.groupBy({
      by: ["status"],
      _count: true,
      where: countsWhere,
    }),
    prisma.adminApprovalRequest.count({
      where: {
        ...baseWhere,
        status: "PENDING",
        expiresAt: { gt: now, lte: expiringBefore },
      },
    }),
  ]);

  // 非导入类审批的 payload 很小，按需补齐；导入类只返回占位，详情接口再读完整值。
  const lightweightIds = items
    .filter((item) => item.policyKey !== "spent.import.execute")
    .map((item) => item.id);
  const payloadRows =
    lightweightIds.length > 0
      ? await prisma.adminApprovalRequest.findMany({
          where: { id: { in: lightweightIds } },
          select: { id: true, payload: true },
        })
      : [];
  const payloadById = new Map(payloadRows.map((row) => [row.id, row.payload]));

  const counts: Record<string, number> = {};
  for (const row of statusCounts) {
    counts[row.status] = row._count;
  }

  return {
    items: items.map((item) =>
      approvalSummary({
        ...item,
        payload:
          item.policyKey === "spent.import.execute"
            ? { previewToken: "[已在列表隐藏，请打开详情查看]" }
            : (payloadById.get(item.id) ?? null),
      })
    ),
    counts,
    expiringSoonCount,
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}

export async function getApprovalRequestForAdmin(admin: AdminUser, id: string) {
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  const isReviewer = admin.role === "owner" || hasAdminPermission(admin, "approvals:review");
  if (!isReviewer && request.requesterId !== admin.id) {
    throw new AdminApprovalError("FORBIDDEN", "无权查看该审批申请", 403);
  }
  return request;
}

async function verifyFreshTotp(admin: AdminUser, totpCode: string): Promise<Date> {
  const failure = await requireFreshAdminTotp(admin.id, totpCode);
  if (failure) {
    let code = "TOTP_INVALID";
    let message = "二次验证失败";
    try {
      const body = (await failure.json()) as { error?: { code?: string; message?: string } };
      code = body.error?.code || code;
      message = body.error?.message || message;
    } catch {
      // ignore
    }
    throw new AdminApprovalError(code, message, failure.status);
  }
  return new Date();
}

async function markExpired(request: AdminApprovalRequest): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.adminApprovalRequest.updateMany({
      where: { id: request.id, status: { in: ["PENDING", "APPROVED", "EXECUTION_FAILED"] } },
      data: { status: "EXPIRED", error: "审批已过期", leaseToken: null, heartbeatAt: null },
    });
    if (updated.count === 0) return;
    await createAuditLogTx(tx, {
      action: "admin_approval_expired",
      targetType: "system",
      targetId: request.id,
      targetLabel: request.policyKey,
      detail: { approvalId: request.id, requesterId: request.requesterId },
      actorType: "SYSTEM",
    });
  });
}

function executorContext(
  request: AdminApprovalRequest
): Parameters<typeof executeApprovalPolicy>[0] {
  return {
    approvalId: request.id,
    policyKey: request.policyKey as ApprovalPolicyKey,
    payload: request.payload as Record<string, unknown>,
    targetId: request.targetId,
    targetLabel: request.targetLabel,
    targetSnapshot:
      request.targetSnapshot && typeof request.targetSnapshot === "object"
        ? (request.targetSnapshot as Record<string, unknown>)
        : null,
    reason: request.reason,
    requester: {
      id: request.requesterId,
      email: request.requesterEmail,
      name: request.requesterName,
      role: request.requesterRole,
    },
    approver: {
      id: request.approverId ?? "",
      email: request.approverEmail,
      name: request.approverName,
      role: "owner",
    },
  };
}

async function executeApprovedRequest(
  requestId: string,
  options: {
    fromStatus?: "APPROVED" | "EXECUTION_FAILED";
    onClaimed?: (request: AdminApprovalRequest, tx: Prisma.TransactionClient) => Promise<void>;
  } = {}
): Promise<ApprovalExecutionOutcome> {
  const fromStatus = options.fromStatus ?? "APPROVED";
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id: requestId } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.status !== fromStatus) {
    throw new AdminApprovalError("INVALID_STATUS", "审批申请当前不可执行", 409);
  }
  if (request.expiresAt.getTime() <= Date.now()) {
    await markExpired(request);
    throw new AdminApprovalError("EXPIRED", "审批申请已过期", 409);
  }
  if (!request.approverId) {
    throw new AdminApprovalError("NOT_APPROVED", "审批人信息缺失", 409);
  }

  // 执行前重新校验审批人：必须仍是有效 owner。
  // 避免审批后被降级/停用/删除的账号继续触发资金或权限操作。
  const approver = await prisma.admin.findFirst({
    where: { id: request.approverId, role: "owner", status: "ACTIVE", deletedAt: null },
    select: { id: true },
  });
  if (!approver) {
    throw new AdminApprovalError("APPROVER_INACTIVE", "审批人已失效，请重新发起审批", 409);
  }

  if (request.payloadHash !== hashPayload(request.payload as Record<string, unknown>)) {
    throw new AdminApprovalError("PAYLOAD_CHANGED", "申请参数已变化，请重新发起", 409);
  }

  const leaseToken = randomUUID();
  // claim 与 onClaimed（重试审计）同事务：审计失败会回滚 EXECUTING，避免卡死租约
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.adminApprovalRequest.updateMany({
      where: { id: request.id, status: fromStatus },
      data: {
        status: "EXECUTING",
        error: null,
        leaseToken,
        heartbeatAt: new Date(),
        ...(fromStatus === "EXECUTION_FAILED" ? { executedAt: null } : {}),
      },
    });
    if (claimed.count === 0) {
      throw new AdminApprovalError("INVALID_STATUS", "审批申请已被处理", 409);
    }
    if (options.onClaimed) {
      await options.onClaimed(request, tx);
    }
  });

  // 心跳续租：长耗时执行（导入、批量删除等）不会被超时补偿任务误判。
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const touchHeartbeat = async () => {
    try {
      await prisma.adminApprovalRequest.updateMany({
        where: { id: request.id, status: "EXECUTING", leaseToken },
        data: { heartbeatAt: new Date() },
      });
    } catch (error) {
      apiConsole.warn("[AdminApproval] 执行心跳更新失败:", error);
    }
  };
  heartbeatTimer = setInterval(() => {
    void touchHeartbeat();
  }, EXECUTING_HEARTBEAT_MS);
  heartbeatTimer.unref?.();

  try {
    const result: ApprovalExecutorResult = await executeApprovalPolicy(executorContext(request));
    const resultMeta = result.resultMeta ?? {};
    const completed = await prisma.adminApprovalRequest.updateMany({
      where: { id: request.id, status: "EXECUTING", leaseToken },
      data: {
        status: "EXECUTED",
        executionResult: toInputJson(resultMeta),
        executedAt: new Date(),
        error: null,
        leaseToken: null,
        heartbeatAt: null,
      },
    });
    if (completed.count === 0) {
      // 业务副作用可能已完成，但租约已被超时任务回收：不能谎报成功。
      await createAuditLogStrict({
        action: "admin_approval_result_unknown",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: {
          approvalId: request.id,
          requesterId: request.requesterId,
          approverId: request.approverId,
          reason: "lease_lost_after_execution",
          resultMeta,
        },
        actorType: "SYSTEM",
      });
      return {
        ok: false,
        status: "EXECUTION_FAILED",
        error: "执行结果未知（执行租约丢失），请核查业务结果后再决定是否重试",
      };
    }
    await createAuditLogStrict({
      action: "admin_approval_executed",
      targetType: "system",
      targetId: request.id,
      targetLabel: request.policyKey,
      detail: {
        approvalId: request.id,
        requesterId: request.requesterId,
        approverId: request.approverId,
        retried: fromStatus === "EXECUTION_FAILED",
        secretIssued: Boolean(result.secret),
        resultMeta,
      },
      actorType: "ADMIN",
      actorEmail: request.approverEmail ?? undefined,
      actorName: request.approverName ?? undefined,
      actorRole: "owner",
      authMethod: "approval",
      adminId: request.approverId,
    });
    return { ok: true, status: "EXECUTED", secret: result.secret, resultMeta };
  } catch (error) {
    const isStale = error instanceof AdminApprovalError && error.code === "STALE";
    const message = error instanceof Error ? error.message : "审批执行失败";
    const failed = await prisma.adminApprovalRequest.updateMany({
      where: { id: request.id, status: "EXECUTING", leaseToken },
      data: {
        status: isStale ? "STALE" : "EXECUTION_FAILED",
        error: message,
        executedAt: new Date(),
        leaseToken: null,
        heartbeatAt: null,
      },
    });
    if (failed.count === 0) {
      await createAuditLogStrict({
        action: "admin_approval_result_unknown",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: {
          approvalId: request.id,
          requesterId: request.requesterId,
          approverId: request.approverId,
          reason: "lease_lost_after_error",
          error: message,
        },
        actorType: "SYSTEM",
      });
      return {
        ok: false,
        status: "EXECUTION_FAILED",
        error: "执行结果未知（执行租约丢失），请核查业务结果后再决定是否重试",
      };
    }
    await createAuditLogStrict({
      action: isStale ? "admin_approval_stale" : "admin_approval_execution_failed",
      targetType: "system",
      targetId: request.id,
      targetLabel: request.policyKey,
      detail: {
        approvalId: request.id,
        requesterId: request.requesterId,
        approverId: request.approverId,
        retried: fromStatus === "EXECUTION_FAILED",
        error: message,
      },
      actorType: "ADMIN",
      actorEmail: request.approverEmail ?? undefined,
      actorName: request.approverName ?? undefined,
      actorRole: "owner",
      authMethod: "approval",
      adminId: request.approverId,
    });
    return {
      ok: false,
      status: isStale ? "STALE" : "EXECUTION_FAILED",
      error: message,
    };
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  }
}

export async function retryApprovalRequest(input: ApprovalDecisionInput) {
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id: input.id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.status !== "EXECUTION_FAILED") {
    throw new AdminApprovalError("INVALID_STATUS", "仅执行失败的审批可以重试", 409);
  }
  if (request.expiresAt.getTime() <= Date.now()) {
    await markExpired(request);
    throw new AdminApprovalError("EXPIRED", "审批申请已过期，无法重试", 409);
  }
  if (
    request.targetId === input.admin.id &&
    (request.policyKey === "admin.delete" ||
      request.policyKey === "admin.status" ||
      request.policyKey === "totp.recovery.issue")
  ) {
    throw new AdminApprovalError("SELF_APPROVAL_FORBIDDEN", "不能重试针对自己的高风险申请", 400);
  }

  if (request.executionMode === "AUTO") {
    if (input.admin.role !== "owner" || !hasAdminPermission(input.admin, "approvals:review")) {
      throw new AdminApprovalError("FORBIDDEN", "仅超级管理员可重试该审批", 403);
    }
  } else {
    if (request.requesterId !== input.admin.id) {
      throw new AdminApprovalError("FORBIDDEN", "只有申请人可以重试该审批", 403);
    }
    if (!hasAdminPermission(input.admin, "approvals:request")) {
      throw new AdminApprovalError("FORBIDDEN", "发起审批权限已失效", 403);
    }
    const policy = getApprovalPolicy(request.policyKey);
    if (!policy || !hasAdminPermission(input.admin, policy.requestPermission)) {
      throw new AdminApprovalError("FORBIDDEN", "审批对应的业务权限已失效", 403);
    }
    if (!hasAdminPermission(input.admin, policy.actionPermission)) {
      throw new AdminApprovalError("FORBIDDEN", "审批对应的执行权限已失效", 403);
    }
  }

  // 先完成 TOTP 校验，再产生改派副作用；避免验证失败却已改写审批人。
  const verifiedAt = await verifyFreshTotp(input.admin, input.totpCode);

  // 原审批人离职/降级后，EXECUTION_FAILED 申请不能永久卡死：
  // 允许当前 owner 以新的 TOTP 审批动作接管执行（仅 AUTO 模式）。
  if (request.executionMode === "AUTO") {
    const approverActive = await prisma.admin.findFirst({
      where: {
        id: request.approverId ?? "",
        role: "owner",
        status: "ACTIVE",
        deletedAt: null,
      },
      select: { id: true },
    });
    // 恢复码是一次性敏感凭证：策略要求只交给审批人并由其交付目标本人。
    // 因此原审批人仍有效时，只允许原审批人重试领取；审批人失效后按下方逻辑改派。
    if (
      approverActive &&
      request.policyKey === "totp.recovery.issue" &&
      request.approverId !== input.admin.id
    ) {
      throw new AdminApprovalError(
        "FORBIDDEN",
        "恢复码只能由原审批人重试并领取，请联系审批人操作",
        403
      );
    }
    if (!approverActive) {
      await prisma.$transaction(async (tx) => {
        const reassigned = await tx.adminApprovalRequest.updateMany({
          where: { id: request.id, status: "EXECUTION_FAILED" },
          data: {
            approverId: input.admin.id,
            approverEmail: input.admin.email,
            approverName: input.admin.name,
            approvedAt: new Date(),
            decisionNote: request.decisionNote
              ? `${request.decisionNote}（原审批人失效，由 ${input.admin.name} 接管重试）`
              : `原审批人失效，由 ${input.admin.name} 接管重试`,
          },
        });
        if (reassigned.count === 0) {
          throw new AdminApprovalError("INVALID_STATUS", "审批申请已被处理", 409);
        }
        await writeApprovalAuditTx(
          tx,
          {
            action: "admin_approval_reassigned",
            targetType: "system",
            targetId: request.id,
            targetLabel: request.policyKey,
            detail: {
              approvalId: request.id,
              previousApproverId: request.approverId,
              newApproverId: input.admin.id,
            },
            actorType: "ADMIN",
            actorEmail: input.admin.email,
            actorName: input.admin.name,
            actorRole: input.admin.role,
            authMethod: "totp",
            adminId: input.admin.id,
          },
          request.id
        );
      });
    }
  }

  const execution = await executeApprovedRequest(request.id, {
    fromStatus: "EXECUTION_FAILED",
    onClaimed: async (claimed, tx) => {
      await writeApprovalAuditTx(
        tx,
        {
          action: "admin_approval_retried",
          targetType: "system",
          targetId: claimed.id,
          targetLabel: claimed.policyKey,
          detail: {
            approvalId: claimed.id,
            requesterId: claimed.requesterId,
            approverId: claimed.approverId,
            retriedBy: input.admin.id,
            retriedAt: verifiedAt.toISOString(),
            previousError: claimed.error,
          },
          actorType: "ADMIN",
          actorEmail: input.admin.email,
          actorName: input.admin.name,
          actorRole: input.admin.role,
          authMethod: "totp",
          sessionJti: null,
          adminId: input.admin.id,
        },
        claimed.id
      );
    },
  });
  const updated = await prisma.adminApprovalRequest.findUnique({ where: { id: request.id } });
  return {
    request: updated ? approvalSummary(updated) : null,
    execution,
    secret: execution.secret ?? null,
  };
}

export async function approveApprovalRequest(input: ApprovalDecisionInput) {
  if (input.admin.role !== "owner") {
    throw new AdminApprovalError("FORBIDDEN", "仅超级管理员可审批", 403);
  }
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id: input.id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.status !== "PENDING") {
    throw new AdminApprovalError("INVALID_STATUS", "审批申请已处理", 409);
  }
  if (request.expiresAt.getTime() <= Date.now()) {
    await markExpired(request);
    throw new AdminApprovalError("EXPIRED", "审批申请已过期", 409);
  }
  if (request.requesterId === input.admin.id) {
    throw new AdminApprovalError("SELF_APPROVAL_FORBIDDEN", "不能批准自己发起的申请", 400);
  }
  if (
    request.targetId === input.admin.id &&
    (request.policyKey === "admin.delete" ||
      request.policyKey === "admin.status" ||
      request.policyKey === "totp.recovery.issue")
  ) {
    throw new AdminApprovalError("SELF_APPROVAL_FORBIDDEN", "不能批准针对自己的高风险申请", 400);
  }

  const verifiedAt = await verifyFreshTotp(input.admin, input.totpCode);
  // 状态迁移与审计同事务：审计失败回滚 APPROVED，避免 1 分钟后被补偿任务静默执行
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.adminApprovalRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: {
        status: "APPROVED",
        approverId: input.admin.id,
        approverEmail: input.admin.email,
        approverName: input.admin.name,
        approvedAt: verifiedAt,
        approvalTotpVerifiedAt: verifiedAt,
        decisionNote: input.note?.trim() || null,
      },
    });
    if (claimed.count === 0) {
      throw new AdminApprovalError("INVALID_STATUS", "审批申请已被处理", 409);
    }
    await writeApprovalAuditTx(
      tx,
      {
        action: "admin_approval_approved",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: {
          approvalId: request.id,
          requesterId: request.requesterId,
          approverId: input.admin.id,
          decisionNote: input.note?.trim() || null,
          approvalTotpVerifiedAt: verifiedAt.toISOString(),
        },
        actorType: "ADMIN",
        actorEmail: input.admin.email,
        actorName: input.admin.name,
        actorRole: input.admin.role,
        authMethod: "totp",
        sessionJti: null,
        adminId: input.admin.id,
      },
      request.id
    );
  });

  if (request.executionMode === "REQUESTER") {
    notifyApprovalEvent(
      "approval.approved",
      `${request.id}:approved-requester`,
      "审批已通过，待申请人执行",
      [
        `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
        `- 审批单：${request.id}`,
        `- 申请人：${request.requesterName || request.requesterEmail || request.requesterId}`,
        "- 审批已通过，请申请人前往审批中心执行并领取一次性密钥",
        approvalNotificationLink(request.id),
      ]
    );
    const updated = await prisma.adminApprovalRequest.findUnique({ where: { id: request.id } });
    return { request: updated ? approvalSummary(updated) : null, execution: null };
  }

  const execution = await executeApprovedRequest(request.id);
  const updated = await prisma.adminApprovalRequest.findUnique({ where: { id: request.id } });
  notifyApprovalEvent(
    execution.ok ? "approval.executed" : "approval.execution_failed",
    `${request.id}:executed:${execution.ok ? "ok" : "failed"}`,
    execution.ok ? "审批已通过并执行" : "审批已通过但执行失败",
    [
      `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
      `- 审批单：${request.id}`,
      `- 申请人：${request.requesterName || request.requesterEmail || request.requesterId}`,
      ...(execution.error ? [`- 错误：${execution.error}`] : []),
      approvalNotificationLink(request.id),
    ]
  );
  return { request: updated ? approvalSummary(updated) : null, execution };
}

export async function rejectApprovalRequest(input: ApprovalDecisionInput) {
  if (input.admin.role !== "owner") {
    throw new AdminApprovalError("FORBIDDEN", "仅超级管理员可审批", 403);
  }
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id: input.id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.status !== "PENDING") {
    throw new AdminApprovalError("INVALID_STATUS", "审批申请已处理", 409);
  }
  if (request.expiresAt.getTime() <= Date.now()) {
    await markExpired(request);
    throw new AdminApprovalError("EXPIRED", "审批申请已过期", 409);
  }
  if (request.requesterId === input.admin.id) {
    throw new AdminApprovalError("SELF_APPROVAL_FORBIDDEN", "不能处理自己发起的申请", 400);
  }
  const decisionNote = input.note?.trim() ?? "";
  if (decisionNote.length < 2) {
    throw new AdminApprovalError("INVALID_REASON", "请填写拒绝原因（至少 2 个字符）", 400);
  }

  const verifiedAt = await verifyFreshTotp(input.admin, input.totpCode);
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.adminApprovalRequest.updateMany({
      where: { id: request.id, status: "PENDING" },
      data: {
        status: "REJECTED",
        approverId: input.admin.id,
        approverEmail: input.admin.email,
        approverName: input.admin.name,
        approvedAt: verifiedAt,
        approvalTotpVerifiedAt: verifiedAt,
        decisionNote: input.note?.trim() || null,
      },
    });
    if (claimed.count === 0) {
      throw new AdminApprovalError("INVALID_STATUS", "审批申请已被处理", 409);
    }
    await writeApprovalAuditTx(
      tx,
      {
        action: "admin_approval_rejected",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: {
          approvalId: request.id,
          requesterId: request.requesterId,
          approverId: input.admin.id,
          decisionNote: input.note?.trim() || null,
        },
        actorType: "ADMIN",
        actorEmail: input.admin.email,
        actorName: input.admin.name,
        actorRole: input.admin.role,
        authMethod: "totp",
        sessionJti: null,
        adminId: input.admin.id,
      },
      request.id
    );
  });

  notifyApprovalEvent("approval.rejected", `${request.id}:rejected`, "审批被拒绝", [
    `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
    `- 审批单：${request.id}`,
    `- 申请人：${escapeWecomInline(request.requesterName || request.requesterEmail || request.requesterId)}`,
    `- 对象：${escapeWecomInline(request.targetLabel ?? request.targetId ?? "-")}`,
    `- 原因：${escapeWecomInline(input.note?.trim() || "未填写")}`,
    approvalNotificationLink(request.id),
  ]);

  const updated = await prisma.adminApprovalRequest.findUnique({ where: { id: request.id } });
  return updated ? approvalSummary(updated) : null;
}

export async function cancelApprovalRequest(admin: AdminUser, id: string) {
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.requesterId !== admin.id) {
    throw new AdminApprovalError("FORBIDDEN", "只能撤回自己的申请", 403);
  }
  if (request.status !== "PENDING") {
    throw new AdminApprovalError("INVALID_STATUS", "当前状态不可撤回", 409);
  }

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.adminApprovalRequest.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    if (claimed.count === 0) {
      throw new AdminApprovalError("INVALID_STATUS", "审批申请已被处理", 409);
    }
    await writeApprovalAuditTx(
      tx,
      {
        action: "admin_approval_cancelled",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: { approvalId: request.id, requesterId: admin.id },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: null,
        adminId: admin.id,
      },
      request.id
    );
  });

  const updated = await prisma.adminApprovalRequest.findUnique({ where: { id } });
  return updated ? approvalSummary(updated) : null;
}

export async function executeRequesterApproval(admin: AdminUser, id: string, totpCode: string) {
  const request = await prisma.adminApprovalRequest.findUnique({ where: { id } });
  if (!request) throw new AdminApprovalError("NOT_FOUND", "审批申请不存在", 404);
  if (request.requesterId !== admin.id) {
    throw new AdminApprovalError("FORBIDDEN", "只有申请人可以执行", 403);
  }
  if (!hasAdminPermission(admin, "approvals:request")) {
    throw new AdminApprovalError("FORBIDDEN", "发起审批权限已失效", 403);
  }
  const policy = getApprovalPolicy(request.policyKey);
  if (!policy || !hasAdminPermission(admin, policy.requestPermission)) {
    throw new AdminApprovalError("FORBIDDEN", "审批对应的业务权限已失效", 403);
  }
  if (!hasAdminPermission(admin, policy.actionPermission)) {
    throw new AdminApprovalError("FORBIDDEN", "审批对应的执行权限已失效", 403);
  }
  if (request.executionMode !== "REQUESTER") {
    throw new AdminApprovalError("INVALID_MODE", "该审批不支持申请人执行", 400);
  }
  if (request.payloadHash !== hashPayload(request.payload as Record<string, unknown>)) {
    throw new AdminApprovalError("PAYLOAD_CHANGED", "申请参数已变化，请重新发起", 409);
  }
  await verifyFreshTotp(admin, totpCode);
  const execution = await executeApprovedRequest(request.id);
  const updated = await prisma.adminApprovalRequest.findUnique({ where: { id } });
  return {
    request: updated ? approvalSummary(updated) : null,
    execution,
    secret: execution.secret ?? null,
  };
}

/** 补偿执行前即失败且不可自动恢复的错误码：直接落 EXECUTION_FAILED，允许 owner 改派重试。 */
const RECONCILE_TERMINAL_CODES = new Set(["APPROVER_INACTIVE", "PAYLOAD_CHANGED", "NOT_APPROVED"]);

async function markApprovedExecutionFailed(
  requestId: string,
  policyKey: string,
  requesterId: string,
  approverId: string | null,
  code: string,
  message: string
): Promise<boolean> {
  let changed = false;
  await prisma.$transaction(async (tx) => {
    const updated = await tx.adminApprovalRequest.updateMany({
      where: { id: requestId, status: "APPROVED" },
      data: {
        status: "EXECUTION_FAILED",
        error: `${message}（${code}）`,
        executedAt: new Date(),
        leaseToken: null,
        heartbeatAt: null,
      },
    });
    if (updated.count === 0) return;
    changed = true;
    await createAuditLogTx(tx, {
      action: "admin_approval_execution_failed",
      targetType: "system",
      targetId: requestId,
      targetLabel: policyKey,
      detail: { approvalId: requestId, requesterId, approverId, code, error: message },
      actorType: "SYSTEM",
    });
  });
  return changed;
}

/**
 * 补偿“审批已通过但执行前进程崩溃”的 AUTO 申请：
 * owner 批准时先写 APPROVED，再调用执行器；若进程在两步之间退出，
 * 申请会永久停在 APPROVED（retry 只接受 EXECUTION_FAILED）。
 * 定时任务扫描停留超过 1 分钟的 APPROVED AUTO 申请并重新执行。
 *
 * 失败处理：
 * - 审批人失效/参数变化等不可自动恢复错误：落 EXECUTION_FAILED，交给 owner 改派重试；
 * - 其余异常保留 APPROVED 等待下一轮（使用稳定幂等键，避免每轮重复告警）。
 */
export async function reconcileStaleApprovedApprovals(now = new Date()): Promise<number> {
  const staleBefore = new Date(now.getTime() - 60 * 1000);
  const stale = await prisma.adminApprovalRequest.findMany({
    where: {
      status: "APPROVED",
      executionMode: "AUTO",
      approvedAt: { lt: staleBefore },
      expiresAt: { gt: now },
    },
    select: {
      id: true,
      policyKey: true,
      requesterId: true,
      approverId: true,
      requesterName: true,
      requesterEmail: true,
    },
    orderBy: { approvedAt: "asc" },
    take: 20,
  });

  let executed = 0;
  for (const request of stale) {
    try {
      const outcome = await executeApprovedRequest(request.id);
      if (outcome.ok) {
        executed += 1;
        continue;
      }
      // 执行器已把状态落为 EXECUTION_FAILED（非抛出路径），需要显式告警；
      // 稳定幂等键保证同一审批只通知一次（Outbox 去重）。
      notifyApprovalEvent(
        "approval.execution_failed",
        `${request.id}:compensated-failed`,
        "审批补偿执行失败",
        [
          `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
          `- 审批单：${request.id}`,
          ...(outcome.error ? [`- 错误：${outcome.error}`] : []),
          "- 可由审批人/owner 在审批中心重试",
        ]
      );
    } catch (error) {
      const code = error instanceof AdminApprovalError ? error.code : "UNKNOWN";
      const message = error instanceof Error ? error.message : String(error);
      apiConsole.warn("[AdminApproval] 补偿执行 APPROVED 申请失败:", request.id, code, message);

      let terminal = false;
      if (RECONCILE_TERMINAL_CODES.has(code)) {
        terminal = await markApprovedExecutionFailed(
          request.id,
          request.policyKey,
          request.requesterId,
          request.approverId,
          code,
          message
        );
      }

      const lines = [
        `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
        `- 审批单：${request.id}`,
        `- 申请人：${request.requesterName || request.requesterEmail || request.requesterId}`,
        `- 错误：${message}`,
        ...(terminal ? ["- 审批已标记为执行失败，owner 可在审批中心改派后重试"] : []),
        approvalNotificationLink(request.id),
      ];
      if (terminal) {
        // 已落 EXECUTION_FAILED，不会再被补偿扫描；一次性直接通知即可。
        notifyApprovalEvent(
          "approval.compensation_failed",
          `${request.id}:compensation-failed:${code}`,
          "审批补偿执行失败（已终止，可改派重试）",
          lines
        );
      } else {
        // 仍停在 APPROVED 会每 5 分钟重试：必须走冷却，避免同一错误反复刷企微。
        notifyWithCooldown({
          eventKey: "approval.compensation_failed",
          ruleKey: `approval-compensation:${request.id}:${code}`,
          count: 1,
          cooldownMs: 60 * 60 * 1000,
          type: "admin",
          title: "审批补偿执行失败",
          lines,
        });
      }
    }
  }
  return executed;
}

export async function expirePendingApprovals(now = new Date()): Promise<number> {
  const staleBefore = new Date(now.getTime() - EXECUTING_TIMEOUT_MS);
  const staleExecuting = await prisma.adminApprovalRequest.findMany({
    where: {
      status: "EXECUTING",
      OR: [
        { heartbeatAt: { lt: staleBefore } },
        { heartbeatAt: null, updatedAt: { lt: staleBefore } },
      ],
    },
    take: 100,
    orderBy: { updatedAt: "asc" },
    select: {
      id: true,
      policyKey: true,
      requesterId: true,
      requesterEmail: true,
      requesterName: true,
      approverId: true,
      leaseToken: true,
    },
  });
  let count = 0;
  for (const request of staleExecuting) {
    const transitioned = await prisma.$transaction(async (tx) => {
      const updated = await tx.adminApprovalRequest.updateMany({
        where: {
          id: request.id,
          status: "EXECUTING",
          leaseToken: request.leaseToken,
          OR: [
            { heartbeatAt: { lt: staleBefore } },
            { heartbeatAt: null, updatedAt: { lt: staleBefore } },
          ],
        },
        data: {
          status: "EXECUTION_FAILED",
          error: "执行超时，请重试",
          executedAt: now,
          leaseToken: null,
          heartbeatAt: null,
        },
      });
      if (updated.count === 0) return false;
      await createAuditLogTx(tx, {
        action: "admin_approval_execution_failed",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: {
          approvalId: request.id,
          requesterId: request.requesterId,
          approverId: request.approverId,
          retried: false,
          error: "执行超时",
        },
        actorType: "SYSTEM",
      });
      return true;
    });
    if (!transitioned) continue;
    count += 1;
    notifyApprovalEvent(
      "approval.execution_timeout",
      `${request.id}:execution-timeout`,
      "审批执行超时",
      [
        `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
        `- 审批单：${request.id}`,
        `- 申请人：${request.requesterName || request.requesterEmail || request.requesterId}`,
        "- 审批已标记为执行失败，可由对应执行人重试",
        approvalNotificationLink(request.id),
      ]
    );
  }

  const expired = await prisma.adminApprovalRequest.findMany({
    where: {
      status: { in: ["PENDING", "APPROVED", "EXECUTION_FAILED"] },
      expiresAt: { lt: now },
    },
    take: 100,
    orderBy: { expiresAt: "asc" },
    select: {
      id: true,
      policyKey: true,
      requesterId: true,
      requesterEmail: true,
      requesterName: true,
    },
  });
  for (const request of expired) {
    const transitioned = await prisma.$transaction(async (tx) => {
      const updated = await tx.adminApprovalRequest.updateMany({
        where: {
          id: request.id,
          status: { in: ["PENDING", "APPROVED", "EXECUTION_FAILED"] },
        },
        data: {
          status: "EXPIRED",
          error: "审批已过期",
          leaseToken: null,
          heartbeatAt: null,
        },
      });
      if (updated.count === 0) return false;
      await createAuditLogTx(tx, {
        action: "admin_approval_expired",
        targetType: "system",
        targetId: request.id,
        targetLabel: request.policyKey,
        detail: { approvalId: request.id, requesterId: request.requesterId },
        actorType: "SYSTEM",
      });
      return true;
    });
    if (!transitioned) continue;
    count += 1;
    notifyApprovalEvent("approval.expired", `${request.id}:expired`, "审批申请已过期", [
      `- 操作：${APPROVAL_POLICIES[request.policyKey as ApprovalPolicyKey]?.label ?? request.policyKey}`,
      `- 审批单：${request.id}`,
      `- 申请人：${request.requesterName || request.requesterEmail || request.requesterId}`,
      approvalNotificationLink(request.id),
    ]);
  }
  return count;
}

const TERMINAL_APPROVAL_STATUSES: AdminApprovalStatus[] = [
  "EXECUTED",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "EXECUTION_FAILED",
  "STALE",
];

function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 审批数据保留策略：
 * - 导入类审批的 payload 含最大 2MB 的加密预览令牌，终态 N 天后清空（默认 3 天）；
 * - 所有终态审批按保留期删除（默认 90 天，ADMIN_APPROVAL_RETENTION_DAYS 可覆盖）。
 * 以 updatedAt 判定，避免长期挂起的申请刚结束就被立即删除。
 */
export async function cleanupAdminApprovals(now = new Date()): Promise<{
  stripped: number;
  deleted: number;
}> {
  const payloadRetentionDays = envPositiveInt("ADMIN_APPROVAL_IMPORT_PAYLOAD_RETENTION_DAYS", 3);
  const retentionDays = envPositiveInt("ADMIN_APPROVAL_RETENTION_DAYS", 90);
  const payloadCutoff = new Date(now.getTime() - payloadRetentionDays * 24 * 60 * 60 * 1000);
  const deleteCutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

  const stripped = await prisma.adminApprovalRequest.updateMany({
    where: {
      policyKey: "spent.import.execute",
      status: { in: TERMINAL_APPROVAL_STATUSES },
      updatedAt: { lt: payloadCutoff },
    },
    data: { payload: { cleaned: true } },
  });

  const deleted = await prisma.adminApprovalRequest.deleteMany({
    where: {
      status: { in: TERMINAL_APPROVAL_STATUSES },
      updatedAt: { lt: deleteCutoff },
    },
  });

  return { stripped: stripped.count, deleted: deleted.count };
}

export async function getOwnerApprovalOverview() {
  const now = new Date();
  const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const [pending, approvedAwaiting, recent, latestPendingRows, activeOwners] = await Promise.all([
    prisma.adminApprovalRequest.count({
      where: { status: "PENDING", expiresAt: { gt: now } },
    }),
    prisma.adminApprovalRequest.count({
      where: { status: "APPROVED", executionMode: "REQUESTER", expiresAt: { gt: now } },
    }),
    prisma.adminApprovalRequest.groupBy({
      by: ["status"],
      where: { createdAt: { gte: last24h } },
      _count: { _all: true },
    }),
    prisma.adminApprovalRequest.findMany({
      where: { status: "PENDING", expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      take: 3,
      // 导入类审批的 previewToken 可达 2MB，概览不加载完整 payload
      omit: { payload: true },
    }),
    prisma.admin.count({ where: { role: "owner", status: "ACTIVE", deletedAt: null } }),
  ]);

  const lightweightIds = latestPendingRows
    .filter((row) => row.policyKey !== "spent.import.execute")
    .map((row) => row.id);
  const payloadRows =
    lightweightIds.length > 0
      ? await prisma.adminApprovalRequest.findMany({
          where: { id: { in: lightweightIds } },
          select: { id: true, payload: true },
        })
      : [];
  const payloadById = new Map(payloadRows.map((row) => [row.id, row.payload]));

  return {
    pending,
    approvedAwaiting,
    activeOwners,
    recent: recent.map((row) => ({ status: row.status, count: row._count._all })),
    latestPending: latestPendingRows.map((row) =>
      approvalSummary({
        ...row,
        payload:
          row.policyKey === "spent.import.execute"
            ? { previewToken: "[已在列表隐藏，请打开详情查看]" }
            : (payloadById.get(row.id) ?? null),
      })
    ),
  };
}
