/**
 * 会员等级工具模块
 * 处理等级计算、外部商城消费额同步、积分联动
 *
 * 规则（2026-09 四档）：
 * - 等级由累计净消费（totalSpent）划定，无固定到期日、实时重算（可升可降）：
 *   普通(注册) / 银卡(≥¥1,000) / 金卡(≥¥5,000) / 钻石(≥¥10,000)
 * - 官网不再直接售卖：消费额变动由外部商城通过签名接口同步入账
 * - 各档首次达档记录 activatedAt（仅成长展示，不产生有效期）
 * - 积分：所有等级消费 1 元 = 1 分（含普通档），立即到账（无冻结期），6 个月过期；
 *   退款冲正可负；账本逻辑见 points-ledger.ts
 * - 兑礼：银卡及以上可兑（普通档仅累积积分、不开积分商城，见 POINT_REDEEM_RATES）
 */
import type { MembershipLevel, Prisma } from "@/generated/prisma/client";
import { revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import {
  POINT_TX_OPTIONS,
  creditSpendPoints,
  refundSpendPoints,
  withPointTxRetry,
} from "@/lib/points-ledger";
import { sendProfileUpdateWebhook, normalizeGender } from "@/lib/profile-webhook";
import { LEVEL_THRESHOLDS, MEMBERSHIP_LEVELS, POINT_EARN_YUAN_PER_POINT } from "@/lib/membership";
import {
  claimSpentOrder,
  normalizeOptionalOrderNo,
  reserveSpentOrderRefund,
  SpentOrderConflictError,
} from "@/lib/spent-order";
import type { SpentOrderSource } from "@/generated/prisma/client";
import { getUtc8DayStart } from "@/lib/timezone";

export class SpentDailyLimitError extends Error {
  readonly code = "SYNC_DAILY_LIMIT_EXCEEDED";
}

/** 冲正金额超过用户当前累计消费，严格模式拒绝部分冲正，避免账实不一致。 */
export class SpentReversalExceedsBalanceError extends Error {
  readonly code = "SPENT_REVERSAL_EXCEEDS_BALANCE";
}

/** 同一 reference 被用于不同方向/金额/订单号：拒绝重复使用，避免退款被静默吞掉。 */
export class SpentSyncReferenceConflictError extends Error {
  readonly code = "SPENT_SYNC_REFERENCE_CONFLICT";
}

/** 严格模式下目标用户必须为 ACTIVE（导入/补录审核等正向入账使用）。 */
export class SpentUserNotActiveError extends Error {
  readonly code = "SPENT_USER_NOT_ACTIVE";
}

/** 撤销/冲正时目标用户已注销：禁止再写入余额或等级变化。 */
export class SpentUserDeletedError extends Error {
  readonly code = "SPENT_USER_DELETED";
}

/**
 * 根据历史消费金额计算会员等级
 * 阈值唯一来源为 lib/membership.ts LEVEL_THRESHOLDS（与前台展示同源，不会漂移）。
 */
export function calculateLevel(totalSpent: number): MembershipLevel {
  let level: MembershipLevel = "REGULAR";
  for (const lvl of MEMBERSHIP_LEVELS) {
    if (totalSpent >= LEVEL_THRESHOLDS[lvl]) level = lvl;
  }
  return level;
}

/** 首次达档激活日字段名（写入 User 表，仅成长展示） */
const ACTIVATED_AT_FIELD: Partial<
  Record<MembershipLevel, "silverActivatedAt" | "goldActivatedAt" | "diamondActivatedAt">
> = {
  SILVER: "silverActivatedAt",
  GOLD: "goldActivatedAt",
  DIAMOND: "diamondActivatedAt",
};

// 外部同步入账的 CAS 重试上限（快照被并发修改时重读重试）
const MAX_SYNC_CAS_RETRIES = 3;

/**
 * 外部系统（商城）消费额变动同步入账
 * 调用时机：POST /api/v1/internal/points/sync（商城签名上报）
 *
 * 官网是消费额/等级/积分权威账本：商城侧的消费额变动通过此函数入账。
 * - 幂等：以 reference 作为商城侧唯一单据号，依赖 SpentSyncRecord 的
 *   @@unique([userId, reference]) 约束，重复上报（P2002）直接返回
 *   当前权威消费额并标记 duplicated=true，不重复入账。
 * - 积分联动：正向变动发放积分（立即到账，无冻结期），负向变动冲正积分（直接冲可用余额，可负）。
 * - 升级：首次达档写入对应 activatedAt。
 *
 * @returns 入账后的权威消费额与等级；用户不存在返回 null
 */
export async function applyExternalSpentSync(
  params: {
    userId: string;
    spentDelta: number; // 消费额变动（元，整数，可为 0）
    reference: string; // 商城侧唯一单据号（幂等键）
    note?: string;
    orderNo?: string | null;
    source?: SpentOrderSource;
    /** 默认 true（保持历史退款钳制行为）；撤销/冲正场景传 false，禁止部分冲正。 */
    allowNegativeClamp?: boolean;
    /** 正向入账时可要求用户当前仍为 ACTIVE，防止注销/封禁与导入并发。 */
    requireActiveUser?: boolean;
    /** 撤销/冲正时禁止对已注销用户写入（事务内二次校验，避免预检后并发注销）。 */
    requireNotDeleted?: boolean;
    /** 外层事务内调用时延后缓存失效与 webhook，由调用方在事务提交后执行。 */
    suppressWebhook?: boolean;
    /** Excel 导入退款行：要求绑定原始订单并受累计退款上限约束。 */
    enforceRefundClaim?: boolean;
  },
  txClient?: Prisma.TransactionClient,
  dailyLimitYuan?: number
): Promise<{
  totalSpent: number;
  membershipLevel: MembershipLevel;
  appliedDelta: number;
  duplicated: boolean;
} | null> {
  const { userId, spentDelta, reference, note, orderNo } = params;
  const source = params.source ?? "MALL_SYNC";
  const allowNegativeClamp = params.allowNegativeClamp ?? true;
  const requireActiveUser = params.requireActiveUser ?? false;
  const requireNotDeleted = params.requireNotDeleted ?? false;
  // 商城退款也必须绑定原消费订单并受原单可退额度约束，避免负向同步任意冲减消费额
  const enforceRefundClaim =
    params.enforceRefundClaim ?? (source === "MALL_SYNC" && spentDelta < 0);
  // 兼容未升级的商城客户端：正向消费以 reference 作为订单号兜底；显式 orderNo 优先。
  const normalizedOrder = normalizeOptionalOrderNo(orderNo ?? (spentDelta > 0 ? reference : null));

  try {
    // 成功入账时事务额外返回 previous（入账前快照），用于提交后判断消费额/等级是否实际变化
    const execute = async (tx: Prisma.TransactionClient) => {
      // 先锁用户行，再检查幂等：并发同 reference 请求会在此串行化，后到者
      // 获锁后能读到先到者已提交的 SpentSyncRecord，返回 duplicated 而不是
      // 触发 SpentOrderConflictError / P2002。
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      // 幂等检查：同一用户同一单据已入账过，直接返回当前权威消费额
      const existing = await tx.spentSyncRecord.findUnique({
        where: { userId_reference: { userId, reference } },
      });
      if (existing) {
        // spentDelta 保存的是钳制后的实际生效值；幂等重试必须比较原始请求值，
        // 否则“退款被 0 下限钳制后重试”会被误判为单据冲突。
        if (
          (existing.requestedDelta ?? existing.spentDelta) !== spentDelta ||
          (existing.orderNoKey ?? null) !== normalizedOrder.orderNoKey ||
          (existing.source !== null && existing.source !== source)
        ) {
          throw new SpentSyncReferenceConflictError();
        }
        const current = await tx.user.findUnique({
          where: { id: userId },
          select: { totalSpent: true, membershipLevel: true },
        });
        if (!current) return null;
        return { ...current, duplicated: true, previous: undefined, appliedDelta: 0 };
      }

      if (
        spentDelta > 0 &&
        dailyLimitYuan &&
        dailyLimitYuan > 0 &&
        (source === "MALL_SYNC" || source === "SPENT_IMPORT")
      ) {
        const daily = await tx.spentSyncRecord.aggregate({
          where: {
            userId,
            source,
            createdAt: { gte: getUtc8DayStart() },
            spentDelta: { gt: 0 },
            revertedAt: null,
          },
          _sum: { spentDelta: true },
        });
        if ((daily._sum.spentDelta ?? 0) + spentDelta > dailyLimitYuan) {
          throw new SpentDailyLimitError();
        }
      }

      if (spentDelta > 0 && normalizedOrder.orderNoKey) {
        await claimSpentOrder(tx, {
          userId,
          orderNo: normalizedOrder.orderNo as string,
          orderNoKey: normalizedOrder.orderNoKey,
          source,
          reference,
          originalAmount: spentDelta,
        });
      }

      // 乐观并发控制（CAS）：以读取快照作为更新条件，快照被并发修改时 updateMany 命中 0 行，
      // 重读快照重试，避免并发同步下丢失更新。
      for (let attempt = 0; attempt < MAX_SYNC_CAS_RETRIES; attempt++) {
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: {
            status: true,
            totalSpent: true,
            membershipLevel: true,
            silverActivatedAt: true,
            goldActivatedAt: true,
            diamondActivatedAt: true,
          },
        });
        if (!user) return null;
        if (requireActiveUser && user.status !== "ACTIVE") {
          throw new SpentUserNotActiveError();
        }
        if (requireNotDeleted && user.status === "DELETED") {
          throw new SpentUserDeletedError();
        }

        // 钳制下限 0：退款累计不得超过历史消费。
        // 撤销/冲正场景必须严格相等，否则“只冲回一部分但批次/审核被标记已撤销”，
        // 之后重新导入/重新审核会凭空制造消费额与积分。
        if (!allowNegativeClamp && user.totalSpent + spentDelta < 0) {
          throw new SpentReversalExceedsBalanceError();
        }
        const newTotalSpent = Math.max(0, user.totalSpent + spentDelta);
        // 实际生效 delta（负数被 0 下限钳制时可能小于请求的 |spentDelta|）。
        // 积分、等级轨迹、导入批次与撤销都必须使用该值，避免撤销时放大消费额。
        const appliedDelta = newTotalSpent - user.totalSpent;
        const newLevel = calculateLevel(newTotalSpent); // 按新消费额重算等级（可升可降）

        // 首次达档激活日（仅写入、不覆盖）
        const activatedField = ACTIVATED_AT_FIELD[newLevel];
        const activatedAt = activatedField && !user[activatedField] ? new Date() : undefined;

        const cas = await tx.user.updateMany({
          where: { id: userId, totalSpent: user.totalSpent },
          data: {
            totalSpent: newTotalSpent,
            membershipLevel: newLevel,
            ...(activatedAt && activatedField ? { [activatedField]: activatedAt } : {}),
          },
        });
        if (cas.count === 0) continue; // 快照过期（并发修改），重读重试

        if (enforceRefundClaim && appliedDelta < 0 && normalizedOrder.orderNoKey) {
          await reserveSpentOrderRefund(tx, {
            userId,
            orderNoKey: normalizedOrder.orderNoKey,
            amount: Math.abs(appliedDelta),
          });
        }

        await tx.spentSyncRecord.create({
          data: {
            userId,
            reference,
            spentDelta: appliedDelta,
            requestedDelta: spentDelta,
            note,
            ...(normalizedOrder.orderNoKey
              ? {
                  orderNo: normalizedOrder.orderNo,
                  orderNoKey: normalizedOrder.orderNoKey,
                  source,
                }
              : {}),
          },
        });

        // 等级变更轨迹（升/降档实时记录，幂等键与同步记录一致）
        if (newLevel !== user.membershipLevel) {
          await tx.membershipLevelChange.create({
            data: {
              userId,
              fromLevel: user.membershipLevel,
              toLevel: newLevel,
              reference,
              note: note ?? `等级变更：${user.membershipLevel} → ${newLevel}`,
            },
          });
        }

        // 积分联动（与消费额同事务，保证账实一致）
        // 所有等级均按 1:1 发放积分（普通档仅累积、不可兑礼，兑礼侧按兑礼率拦截）
        if (appliedDelta > 0) {
          const credited = await creditSpendPoints(tx, {
            userId,
            amount: Math.floor(appliedDelta / POINT_EARN_YUAN_PER_POINT),
            reference: `points:${reference}`,
            note: note ?? "消费发放积分",
          });
          if (credited && credited.duplicated) {
            throw new Error("SPENT_POINTS_LEDGER_CONFLICT");
          }
        } else if (appliedDelta < 0) {
          const refunded = await refundSpendPoints(tx, {
            userId,
            amount: Math.floor(-appliedDelta / POINT_EARN_YUAN_PER_POINT),
            reference: `points:${reference}`,
            note: note ?? "退款冲正积分",
          });
          if (refunded && refunded.duplicated) {
            throw new Error("SPENT_POINTS_LEDGER_CONFLICT");
          }
        }

        return {
          totalSpent: newTotalSpent,
          membershipLevel: newLevel,
          appliedDelta,
          duplicated: false,
          previous: { totalSpent: user.totalSpent, membershipLevel: user.membershipLevel },
        };
      }
      // CAS 重试耗尽（持续高频并发冲突），抛出后由 withPointTxRetry/路由层兜底
      throw new Error("SPENT_SYNC_CAS_CONFLICT");
    };
    const txOutcome = txClient
      ? await execute(txClient)
      : await withPointTxRetry(() => prisma.$transaction(execute, POINT_TX_OPTIONS));

    if (txOutcome) {
      const result = {
        totalSpent: txOutcome.totalSpent,
        membershipLevel: txOutcome.membershipLevel,
        appliedDelta: txOutcome.appliedDelta,
        duplicated: txOutcome.duplicated,
      };
      apiConsole.info(
        `[SpentSync] 外部同步入账：用户 ${userId} 消费 ${
          spentDelta >= 0 ? "+" : ""
        }${spentDelta}（ref=${reference}），累计消费 ${result.totalSpent}，等级 ${
          result.membershipLevel
        }`
      );
      if (!params.suppressWebhook) invalidateProfileCache();

      // 消费额/等级实际变化时，向已授权且配置 webhookUri 的子项目实时推送
      // （等级没变但 totalSpent 变了也要推：银卡"每满 ¥1,000 加 20 次"依赖 totalSpent 本身）。
      // fire-and-forget：catch 兜底，不阻塞入账主流程。
      if (
        !params.suppressWebhook &&
        !result.duplicated &&
        txOutcome.previous &&
        (txOutcome.previous.totalSpent !== result.totalSpent ||
          txOutcome.previous.membershipLevel !== result.membershipLevel)
      ) {
        pushMembershipUpdateWebhook(userId, result).catch((err) =>
          apiConsole.warn(`[SpentSync] 会员信息 webhook 推送失败（不影响入账）:`, err)
        );
      }
      return result;
    }
    return null;
  } catch (error) {
    if (error instanceof SpentOrderConflictError) throw error;
    // P2002 仅在确实是同一 SpentSyncRecord 时才算幂等；其他唯一键冲突不能静默吞掉
    if ((error as { code?: string }).code === "P2002") {
      const duplicate = await prisma.spentSyncRecord?.findUnique({
        where: { userId_reference: { userId, reference } },
        select: {
          id: true,
          requestedDelta: true,
          spentDelta: true,
          orderNoKey: true,
          source: true,
        },
      });
      if (duplicate) {
        // 与正常幂等分支同口径：同一 reference 但金额/订单/来源不一致时视为冲突，
        // 不能静默当重复上报吞掉（并发的修正请求可能携带不同载荷）。
        if (
          (duplicate.requestedDelta ?? duplicate.spentDelta) !== spentDelta ||
          (duplicate.orderNoKey ?? null) !== normalizedOrder.orderNoKey ||
          (duplicate.source !== null && duplicate.source !== source)
        ) {
          throw new SpentSyncReferenceConflictError();
        }
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { totalSpent: true, membershipLevel: true },
        });
        if (!user) return null;
        apiConsole.info(`[SpentSync] 外部同步重复上报（ref=${reference}），按幂等处理`);
        return { ...user, duplicated: true, appliedDelta: 0 };
      }
      if (normalizedOrder.orderNoKey) {
        const claim = await prisma.spentOrderClaim?.findUnique({
          where: { orderNoKey: normalizedOrder.orderNoKey },
          select: { source: true },
        });
        if (claim) {
          throw new SpentOrderConflictError(normalizedOrder.orderNoKey, claim.source);
        }
      }
      apiConsole.error(`[SpentSync] 唯一键冲突但不是重复单据（ref=${reference}）`, error);
    }
    throw error;
  }
}

/**
 * 失效 profile 缓存，确保 AuthContext 拉取最新等级。
 * 消费额/等级变动的所有入口（外部同步等）都应调用。
 * 用 { expire: 0 } 而非 "max"：缓存失效后的第一次请求必须阻塞重取，
 * 否则紧随其后的 refreshUser 会拿到旧资料（stale-while-revalidate）。
 */
export function invalidateProfileCache(): void {
  try {
    revalidateTag("user-profile", { expire: 0 });
  } catch {
    // revalidateTag 在非请求上下文中可能失败（如 standalone 模式），忽略
  }
}

/**
 * 消费入账后推送会员信息变更 webhook（fire-and-forget，调用方负责 catch）。
 *
 * 查询用户当前资料组装 profile 快照（与 /api/user/profile 变更推送的组装方式一致，
 * birthday 转 ISO 字符串），membership 携带入账后的权威等级与累计消费额。
 */
export async function pushMembershipUpdateWebhook(
  userId: string,
  result: { totalSpent: number; membershipLevel: MembershipLevel }
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { nickname: true, avatar: true, birthday: true, gender: true, phone: true },
  });
  if (!user) return;
  await sendProfileUpdateWebhook(
    userId,
    {
      nickname: user.nickname,
      avatar: user.avatar,
      birthday: user.birthday?.toISOString() ?? null,
      gender: normalizeGender(user.gender),
      phone: user.phone,
    },
    { level: result.membershipLevel, totalSpent: result.totalSpent }
  );
}
