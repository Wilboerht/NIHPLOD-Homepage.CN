import { Prisma } from "@/generated/prisma/client";
import { ADVISOR_CHANNEL, SUPPORT_STATUS, type SupportStatus } from "@/lib/advisor-support";

/**
 * 客服会话状态机。
 *
 * 所有状态/接待人变更都通过条件更新完成：
 * - 读取到旧状态/版本后再写回；
 * - 写入时校验 status + stateVersion；
 * - 冲突由调用方决定重试或返回 409。
 *
 * 这样可以避免转人工/关闭/恢复 AI/迟到 AI 回复之间的 ABA 竞态。
 */

export class SupportStateConflict extends Error {
  readonly code = "SUPPORT_STATE_CONFLICT";

  constructor(message = "会话状态已发生变化，请刷新后重试") {
    super(message);
    this.name = "SupportStateConflict";
  }
}

export class SupportAdminCapacityError extends Error {
  readonly code = "SUPPORT_ADMIN_CAPACITY";
  readonly limit: number;

  constructor(limit: number) {
    super(`当前客服同时接待人数已达上限（${limit}），请先结束或恢复 AI 一个会话`);
    this.name = "SupportAdminCapacityError";
    this.limit = limit;
  }
}

export class SupportQueueOrderError extends Error {
  readonly code = "SUPPORT_QUEUE_ORDER";

  constructor() {
    super("请先接待更早的排队用户，当前会话暂不可接待");
    this.name = "SupportQueueOrderError";
  }
}

export type SupportStateTx = Prisma.TransactionClient;

export interface TransitionSupportConversationInput {
  conversationId: string;
  toStatus: SupportStatus;
  /** 允许从哪些状态迁移；不传则不限制（仍然校验 stateVersion） */
  fromStatuses?: SupportStatus[];
  /** 读取到的 stateVersion；不传则只校验状态 */
  expectedStateVersion?: number;
  /** 除 status/stateVersion 外的附加字段 */
  data?: Prisma.SupportConversationUpdateManyMutationInput;
}

export interface TransitionedConversation {
  id: string;
  status: string;
  /** 变更前状态；用于决定是否写“人工接入”等系统消息（部分调用方可不提供） */
  previousStatus?: string;
  stateVersion: number;
  assignedAdminId: string | null;
  assignedAdminAt: Date | null;
}

export async function transitionSupportConversation(
  tx: SupportStateTx,
  input: TransitionSupportConversationInput
): Promise<TransitionedConversation> {
  const where: Prisma.SupportConversationWhereInput = {
    id: input.conversationId,
    ...(input.fromStatuses ? { status: { in: input.fromStatuses } } : {}),
    ...(typeof input.expectedStateVersion === "number"
      ? { stateVersion: input.expectedStateVersion }
      : {}),
  };

  const updated = await tx.supportConversation.updateMany({
    where,
    data: {
      ...(input.data ?? {}),
      status: input.toStatus,
      stateVersion: { increment: 1 },
    },
  });

  if (updated.count === 0) {
    throw new SupportStateConflict();
  }

  return tx.supportConversation.findUniqueOrThrow({
    where: { id: input.conversationId },
    select: {
      id: true,
      status: true,
      stateVersion: true,
      assignedAdminId: true,
      assignedAdminAt: true,
    },
  });
}

export const SUPPORT_CLAIM_LEASE_MS = 15 * 60 * 1000;

/** 判断接待归属是否已超过抢占租约（历史缺失 assignedAdminAt 视为已过期）。 */
export function isSupportClaimStale(assignedAdminAt: Date | null, now = new Date()): boolean {
  if (!assignedAdminAt) return true;
  return assignedAdminAt.getTime() < now.getTime() - SUPPORT_CLAIM_LEASE_MS;
}

export function getSupportAdminActiveLimit(): number {
  const value = Number(process.env.ADVISOR_ADMIN_ACTIVE_LIMIT);
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value : 5;
}

function strictQueueOrder(): boolean {
  return process.env.ADVISOR_QUEUE_STRICT_FIFO !== "false";
}

export interface ClaimSupportConversationInput {
  conversationId: string;
  adminId: string;
  expectedStateVersion?: number;
  now?: Date;
}

/**
 * 接待抢占：未接待、本人接待、或其他客服接待已超过 15 分钟时才允许。
 * 抢占成功会停止 AI 并进入 HUMAN_ACTIVE，同时递增 stateVersion。
 */
export async function claimSupportConversation(
  tx: SupportStateTx,
  input: ClaimSupportConversationInput
): Promise<TransitionedConversation> {
  const now = input.now ?? new Date();
  const staleBefore = new Date(now.getTime() - SUPPORT_CLAIM_LEASE_MS);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-admin:${input.adminId}`}))`;

  const current = await tx.supportConversation.findUnique({
    where: { id: input.conversationId },
    select: { status: true, assignedAdminId: true, handoffRequestedAt: true },
  });
  if (!current) throw new SupportStateConflict("会话不存在或已删除");
  if (
    current.status === SUPPORT_STATUS.HUMAN_REQUESTED &&
    !current.assignedAdminId &&
    current.handoffRequestedAt &&
    strictQueueOrder()
  ) {
    const older = await tx.supportConversation.findFirst({
      where: {
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.HUMAN_REQUESTED,
        assignedAdminId: null,
        id: { not: input.conversationId },
        handoffRequestedAt: { lt: current.handoffRequestedAt },
      },
      select: { id: true },
    });
    if (older) throw new SupportQueueOrderError();
  }

  const activeCount = await tx.supportConversation.count({
    where: {
      channel: ADVISOR_CHANNEL,
      status: SUPPORT_STATUS.HUMAN_ACTIVE,
      assignedAdminId: input.adminId,
      id: { not: input.conversationId },
    },
  });
  const limit = getSupportAdminActiveLimit();
  if (activeCount >= limit) throw new SupportAdminCapacityError(limit);

  const updated = await tx.supportConversation.updateMany({
    where: {
      id: input.conversationId,
      status: {
        in: [
          SUPPORT_STATUS.AI_ACTIVE,
          SUPPORT_STATUS.CLOSED,
          SUPPORT_STATUS.HUMAN_REQUESTED,
          SUPPORT_STATUS.HUMAN_ACTIVE,
        ],
      },
      ...(typeof input.expectedStateVersion === "number"
        ? { stateVersion: input.expectedStateVersion }
        : {}),
      OR: [
        { assignedAdminId: null },
        { assignedAdminId: input.adminId },
        { assignedAdminAt: null },
        { assignedAdminAt: { lt: staleBefore } },
      ],
    },
    data: {
      assignedAdminId: input.adminId,
      assignedAdminAt: now,
      status: SUPPORT_STATUS.HUMAN_ACTIVE,
      closedAt: null,
      handoffRequestedAt: null,
      aiGeneratingAt: null,
      stateVersion: { increment: 1 },
    },
  });

  if (updated.count === 0) {
    throw new SupportStateConflict("该会话已被其他客服接待，请刷新后重试");
  }

  const result = await tx.supportConversation.findUniqueOrThrow({
    where: { id: input.conversationId },
    select: {
      id: true,
      status: true,
      stateVersion: true,
      assignedAdminId: true,
      assignedAdminAt: true,
    },
  });
  return { ...result, previousStatus: current.status };
}

/** 当前管理员正在人工接待的会话数（不传 excludeConversationId 时用于容量展示）。 */
export async function getSupportAdminActiveCount(
  tx: Pick<SupportStateTx, "supportConversation">,
  adminId: string,
  excludeConversationId?: string
): Promise<number> {
  return tx.supportConversation.count({
    where: {
      channel: ADVISOR_CHANNEL,
      status: SUPPORT_STATUS.HUMAN_ACTIVE,
      assignedAdminId: adminId,
      ...(excludeConversationId ? { id: { not: excludeConversationId } } : {}),
    },
  });
}

export interface ReleaseSupportConversationInput {
  conversationId: string;
  adminId: string;
  now?: Date;
}

/**
 * 将本人接待的会话释放回待人工队列。
 * 只允许释放仍由本人接待的 HUMAN_ACTIVE/HUMAN_REQUESTED 会话；
 * 释放后重新计算排队时间（排到队尾），不关闭会话。
 */
export async function releaseSupportConversation(
  tx: SupportStateTx,
  input: ReleaseSupportConversationInput
): Promise<TransitionedConversation | null> {
  const now = input.now ?? new Date();
  const current = await tx.supportConversation.findUnique({
    where: { id: input.conversationId },
    select: { status: true, assignedAdminId: true, stateVersion: true },
  });
  if (!current) throw new SupportStateConflict("会话不存在");
  if (current.assignedAdminId !== input.adminId) {
    throw new SupportStateConflict("只能释放自己接待的会话");
  }
  if (
    current.status !== SUPPORT_STATUS.HUMAN_ACTIVE &&
    current.status !== SUPPORT_STATUS.HUMAN_REQUESTED
  ) {
    throw new SupportStateConflict("当前会话状态不可释放");
  }

  const updated = await tx.supportConversation.updateMany({
    where: {
      id: input.conversationId,
      assignedAdminId: input.adminId,
      status: current.status,
      stateVersion: current.stateVersion,
    },
    data: {
      assignedAdminId: null,
      assignedAdminAt: null,
      status: SUPPORT_STATUS.HUMAN_REQUESTED,
      handoffRequestedAt: now,
      closedAt: null,
      stateVersion: { increment: 1 },
    },
  });
  if (updated.count === 0) throw new SupportStateConflict();
  const result = await tx.supportConversation.findUniqueOrThrow({
    where: { id: input.conversationId },
    select: {
      id: true,
      status: true,
      stateVersion: true,
      assignedAdminId: true,
      assignedAdminAt: true,
    },
  });
  return { ...result, previousStatus: current.status };
}

export interface TransferSupportConversationInput {
  conversationId: string;
  targetAdminId: string;
  expectedStateVersion?: number;
  now?: Date;
}

/**
 * 把会话转接给另一位客服：
 * - 目标客服必须未达并发上限；
 * - 只允许从人工待接待/人工接待状态转接；
 * - 目标客服接管后 refreshed assignedAdminAt，后者按自己的节奏继续回复。
 */
export async function transferSupportConversation(
  tx: SupportStateTx,
  input: TransferSupportConversationInput
): Promise<TransitionedConversation> {
  const now = input.now ?? new Date();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-admin:${input.targetAdminId}`}))`;

  const current = await tx.supportConversation.findUnique({
    where: { id: input.conversationId },
    select: { status: true, stateVersion: true, assignedAdminId: true },
  });
  if (!current) throw new SupportStateConflict("会话不存在");
  if (
    current.status !== SUPPORT_STATUS.HUMAN_ACTIVE &&
    current.status !== SUPPORT_STATUS.HUMAN_REQUESTED
  ) {
    throw new SupportStateConflict("仅人工待接待/接待中的会话可以转接");
  }

  const activeCount = await tx.supportConversation.count({
    where: {
      channel: ADVISOR_CHANNEL,
      status: SUPPORT_STATUS.HUMAN_ACTIVE,
      assignedAdminId: input.targetAdminId,
      id: { not: input.conversationId },
    },
  });
  const limit = getSupportAdminActiveLimit();
  if (activeCount >= limit) throw new SupportAdminCapacityError(limit);

  const updated = await tx.supportConversation.updateMany({
    where: {
      id: input.conversationId,
      status: { in: [SUPPORT_STATUS.HUMAN_ACTIVE, SUPPORT_STATUS.HUMAN_REQUESTED] },
      ...(typeof input.expectedStateVersion === "number"
        ? { stateVersion: input.expectedStateVersion }
        : {}),
    },
    data: {
      assignedAdminId: input.targetAdminId,
      assignedAdminAt: now,
      status: SUPPORT_STATUS.HUMAN_ACTIVE,
      closedAt: null,
      handoffRequestedAt: null,
      stateVersion: { increment: 1 },
    },
  });
  if (updated.count === 0) {
    throw new SupportStateConflict("会话状态已变化，请刷新后重试");
  }

  const result = await tx.supportConversation.findUniqueOrThrow({
    where: { id: input.conversationId },
    select: {
      id: true,
      status: true,
      stateVersion: true,
      assignedAdminId: true,
      assignedAdminAt: true,
    },
  });
  return { ...result, previousStatus: current.status };
}

export function isSupportStateConflict(error: unknown): error is SupportStateConflict {
  return error instanceof SupportStateConflict;
}
