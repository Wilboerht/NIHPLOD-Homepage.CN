/**
 * 直连资金操作的日累计上限。
 *
 * 审批阈值只限制“单笔金额”，可被拆单绕过（例如多次 999 分调整）。
 * 这里按 UTC+8 自然日汇总审计流水，对**未经 owner 审批**的直连操作施加上限，
 * 超过后必须走审批中心由 owner 处理。
 *
 * 统计口径：AuditLog.detail 中的金额字段；authMethod='approval' 的审批执行流水不计入，
 * 避免 owner 已审批的大额操作反过来占用申请人额度。
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./prisma";
import { getUtc8DayStart } from "./timezone";

const DEFAULT_DIRECT_POINTS_DAILY_CAP = 5_000;
const DEFAULT_DIRECT_REFUND_DAILY_CAP = 5_000;

export class DirectMoneyLimitExceededError extends Error {
  readonly code = "DIRECT_LIMIT_EXCEEDED";

  constructor(
    public readonly used: number,
    public readonly requested: number,
    public readonly cap: number
  ) {
    super(`今日直连操作累计 ${used + requested}，超过上限 ${cap}`);
    this.name = "DirectMoneyLimitExceededError";
  }
}

function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function getDirectPointsDailyCap(): number {
  return envPositiveInt("ADMIN_DIRECT_POINTS_DAILY_CAP", DEFAULT_DIRECT_POINTS_DAILY_CAP);
}

export function getDirectRefundDailyCap(): number {
  return envPositiveInt("ADMIN_DIRECT_REFUND_DAILY_CAP", DEFAULT_DIRECT_REFUND_DAILY_CAP);
}

async function sumAuditAmount(params: {
  adminId: string;
  actions: readonly string[];
  field: "amount" | "refundedPoints";
  since: Date;
}): Promise<number> {
  let total = 0;
  for (const action of params.actions) {
    const rows = await prisma.$queryRaw<Array<{ total: bigint | number | null }>>`
      SELECT COALESCE(SUM(ABS(COALESCE(("detail"->>${params.field})::numeric, 0))), 0)::bigint AS total
      FROM "AuditLog"
      WHERE "adminId" = ${params.adminId}
        AND "action" = ${action}
        AND "outcome" = 'SUCCESS'
        AND "authMethod" IS DISTINCT FROM 'approval'
        AND "createdAt" >= ${params.since}
    `;
    total += Number(rows[0]?.total ?? 0);
  }
  return total;
}

/** 预测本次操作是否会触发积分直连日累计上限（用于判断是否可发起审批）。 */
export async function wouldExceedPointsDirectLimit(
  adminId: string,
  amount: number
): Promise<boolean> {
  if (typeof prisma.$queryRaw !== "function") return false;
  const cap = getDirectPointsDailyCap();
  const used = await sumAuditAmount({
    adminId,
    actions: ["user_points_adjust"],
    field: "amount",
    since: getUtc8DayStart(new Date()),
  });
  return used + Math.abs(amount) > cap;
}

/** 预测本次操作是否会触发退分直连日累计上限。 */
export async function wouldExceedRefundDirectLimit(
  adminId: string,
  points: number
): Promise<boolean> {
  if (typeof prisma.$queryRaw !== "function") return false;
  const cap = getDirectRefundDailyCap();
  const used = await sumAuditAmount({
    adminId,
    actions: ["point_redemption_cancel", "point_redemption_refund"],
    field: "refundedPoints",
    since: getUtc8DayStart(new Date()),
  });
  return used + Math.abs(points) > cap;
}

/** 积分人工调整直连额度校验（amount 取绝对值）。 */
export async function assertDirectPointsLimit(adminId: string, amount: number): Promise<void> {
  const cap = getDirectPointsDailyCap();
  const used = await sumAuditAmount({
    adminId,
    actions: ["user_points_adjust"],
    field: "amount",
    since: getUtc8DayStart(new Date()),
  });
  const requested = Math.abs(amount);
  if (used + requested > cap) {
    throw new DirectMoneyLimitExceededError(used, requested, cap);
  }
}

/** 取消兑换/售后退分直连额度校验。 */
export async function assertDirectRefundLimit(adminId: string, points: number): Promise<void> {
  const cap = getDirectRefundDailyCap();
  const used = await sumAuditAmount({
    adminId,
    actions: ["point_redemption_cancel", "point_redemption_refund"],
    field: "refundedPoints",
    since: getUtc8DayStart(new Date()),
  });
  const requested = Math.abs(points);
  if (used + requested > cap) {
    throw new DirectMoneyLimitExceededError(used, requested, cap);
  }
}

export type DirectLimitKind = "points" | "refund";

const DIRECT_LIMIT_CONFIG: Record<
  DirectLimitKind,
  { actions: readonly string[]; field: "amount" | "refundedPoints"; cap: number }
> = {
  points: { actions: ["user_points_adjust"], field: "amount", cap: getDirectPointsDailyCap() },
  refund: {
    actions: ["point_redemption_cancel", "point_redemption_refund"],
    field: "refundedPoints",
    cap: getDirectRefundDailyCap(),
  },
};

function utc8DayKey(now: Date): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function sumAuditAmountTx(
  tx: Prisma.TransactionClient,
  params: {
    adminId: string;
    actions: readonly string[];
    field: "amount" | "refundedPoints";
    since: Date;
  }
): Promise<number> {
  let total = 0;
  for (const action of params.actions) {
    const rows = await tx.$queryRaw<Array<{ total: bigint | number | null }>>`
      SELECT COALESCE(SUM(ABS(COALESCE(("detail"->>${params.field})::numeric, 0))), 0)::bigint AS total
      FROM "AuditLog"
      WHERE "adminId" = ${params.adminId}
        AND "action" = ${action}
        AND "outcome" = 'SUCCESS'
        AND "authMethod" IS DISTINCT FROM 'approval'
        AND "createdAt" >= ${params.since}
    `;
    total += Number(rows[0]?.total ?? 0);
  }
  return total;
}

/**
 * 与业务操作同一事务内占用直连额度：
 * - 先拿 advisory lock，避免并发请求同时通过检查；
 * - 计数器不存在时按当日 AuditLog 惰性初始化（兼容上线当天）；
 * - 业务事务失败会整体回滚，不会留下“只扣额度未办事”的残留。
 *
 * 审批执行（authMethod=approval）不得调用本函数。
 */
/** 清理过期的日累计计数器（只保留最近 N 天，默认 30 天）。 */
export async function cleanupDirectLimitCounters(days = 30): Promise<number> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const dayCutoff = new Date(cutoff.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const result = await prisma.adminDirectLimitCounter.deleteMany({
    where: { day: { lt: dayCutoff } },
  });
  return result.count;
}

export async function consumeDirectLimitTx(
  tx: Prisma.TransactionClient,
  input: { adminId: string; kind: DirectLimitKind; amount: number; now?: Date }
): Promise<void> {
  const requested = Math.abs(Math.trunc(input.amount));
  if (requested <= 0) return;
  const now = input.now ?? new Date();
  const config = DIRECT_LIMIT_CONFIG[input.kind];
  const cap = config.cap;
  const day = utc8DayKey(now);

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`direct-limit:${input.adminId}:${day}:${input.kind}`}))`;

  const existing = await tx.adminDirectLimitCounter.findUnique({
    where: { adminId_day_kind: { adminId: input.adminId, day, kind: input.kind } },
    select: { id: true, used: true },
  });

  let used = existing?.used ?? 0;
  if (!existing) {
    // 上线当天：从已成功直连审计流水补齐当日已用额度。
    used = await sumAuditAmountTx(tx, {
      adminId: input.adminId,
      actions: config.actions,
      field: config.field,
      since: getUtc8DayStart(now),
    });
    await tx.adminDirectLimitCounter.create({
      data: { adminId: input.adminId, day, kind: input.kind, used },
    });
  }

  if (used + requested > cap) {
    throw new DirectMoneyLimitExceededError(used, requested, cap);
  }
  await tx.adminDirectLimitCounter.update({
    where: { adminId_day_kind: { adminId: input.adminId, day, kind: input.kind } },
    data: { used: { increment: requested } },
  });
}
