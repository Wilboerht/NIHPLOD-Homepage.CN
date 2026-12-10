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
