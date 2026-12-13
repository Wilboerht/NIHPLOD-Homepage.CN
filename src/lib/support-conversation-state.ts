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

const CLAIM_LEASE_MS = 15 * 60 * 1000;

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
  const staleBefore = new Date(now.getTime() - CLAIM_LEASE_MS);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-admin:${input.adminId}`}))`;

  const current = await tx.supportConversation.findUnique({
    where: { id: input.conversationId },
    select: { status: true, assignedAdminId: true, handoffRequestedAt: true },
  });
  if (!current) throw new SupportStateConflict("会话不存在或已关闭");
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
      stateVersion: { increment: 1 },
    },
  });

  if (updated.count === 0) {
    throw new SupportStateConflict("该会话已被其他客服接待，请刷新后重试");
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

export async function releaseSupportConversation(
  tx: SupportStateTx,
  conversationId: string,
  adminId: string
): Promise<boolean> {
  const updated = await tx.supportConversation.updateMany({
    where: { id: conversationId, assignedAdminId: adminId },
    data: {
      assignedAdminId: null,
      assignedAdminAt: null,
      stateVersion: { increment: 1 },
    },
  });
  return updated.count > 0;
}

export function isSupportStateConflict(error: unknown): error is SupportStateConflict {
  return error instanceof SupportStateConflict;
}
