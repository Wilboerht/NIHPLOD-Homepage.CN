/**
 * 系统告警生命周期采集。
 *
 * - `collectSystemAlertCounts` 只做无权限过滤的全局计数，供状态同步与事件页使用；
 * - `syncSystemAlertStates` 由 cron 周期执行，把计数变化折叠成“触发/恢复”事件；
 * - 使用 advisory lock 序列化并发同步，避免重复事件。
 */
import { prisma } from "./prisma";
import { APPROVAL_EXPIRING_SOON_MS } from "./admin-approval-policy";
import {
  SYSTEM_ALERT_DEFINITIONS,
  buildSystemAlerts,
  type SystemAlert,
  type SystemAlertCounts,
} from "./system-alerts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SYNC_ADVISORY_LOCK = "system-alert-state-sync";

export interface SystemAlertTransitionResult {
  key: string;
  transition: "ACTIVATED" | "RESOLVED";
  count: number;
  previousCount: number;
}

export interface ActiveSystemAlertState {
  key: string;
  label: string;
  href: string;
  severity: SystemAlert["severity"];
  count: number;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
}

type AlertCountClient = Pick<
  typeof prisma,
  | "accountDeletionRequest"
  | "webhookDeliveryFailure"
  | "backchannelLogoutFailure"
  | "cronTaskRun"
  | "adminApprovalRequest"
  | "emailAccount"
>;

/** 全局计算 5 类系统告警计数（不考虑当前管理员权限）。 */
export async function collectSystemAlertCounts(
  now = new Date(),
  client: AlertCountClient = prisma
): Promise<SystemAlertCounts> {
  const expiringBefore = new Date(now.getTime() + APPROVAL_EXPIRING_SOON_MS);
  const last24h = new Date(now.getTime() - DAY_MS);

  const [
    failedAccountDeletions,
    webhookFailures,
    backchannelFailures,
    cronFailures24h,
    pendingApprovalsExpiringSoon,
    emailSyncFailures,
  ] = await Promise.all([
    client.accountDeletionRequest.count({ where: { status: "FAILED" } }),
    client.webhookDeliveryFailure.count(),
    client.backchannelLogoutFailure.count(),
    client.cronTaskRun.count({
      where: {
        startedAt: { gte: last24h },
        OR: [{ status: { in: ["FAILED", "TIMEOUT"] } }, { status: null, success: false }],
      },
    }),
    client.adminApprovalRequest.count({
      where: { status: "PENDING", expiresAt: { gt: now, lte: expiringBefore } },
    }),
    client.emailAccount.count({ where: { isEnabled: true, lastSyncError: { not: null } } }),
  ]);

  return {
    failedAccountDeletions,
    webhookFailures: webhookFailures + backchannelFailures,
    cronFailures24h,
    pendingApprovalsExpiringSoon,
    emailSyncFailures,
  };
}

/**
 * 同步系统告警状态并写入触发/恢复事件。
 * @param now 本次检测时间（事件 occurredAt / lastSeenAt）
 * @param countsOverride 测试或调用方已有计数时传入，避免重复查询
 */
export async function syncSystemAlertStates(
  now = new Date(),
  countsOverride?: SystemAlertCounts
): Promise<SystemAlertTransitionResult[]> {
  return prisma.$transaction(async (tx) => {
    // 并发同步时只有一个实例写入；拿不到锁直接跳过，下个周期再试。
    const lock = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${SYNC_ADVISORY_LOCK})::bigint) AS "locked"
    `;
    if (!lock[0]?.locked) return [];

    // 计数在拿到锁之后读取，避免两个并发同步使用过期计数来回切换状态。
    const counts = countsOverride ?? (await collectSystemAlertCounts(now, tx));
    const activeCountByKey = new Map(
      buildSystemAlerts(counts).map((alert) => [alert.key, alert.count])
    );

    const states = await tx.systemAlertState.findMany();
    const stateByKey = new Map(states.map((state) => [state.key, state]));
    const transitions: SystemAlertTransitionResult[] = [];

    for (const definition of SYSTEM_ALERT_DEFINITIONS) {
      const count = activeCountByKey.get(definition.key) ?? 0;
      const existing = stateByKey.get(definition.key);
      const isActive = count > 0;

      if (!existing) {
        await tx.systemAlertState.create({
          data: {
            key: definition.key,
            active: isActive,
            count,
            firstSeenAt: isActive ? now : null,
            lastSeenAt: isActive ? now : null,
            resolvedAt: null,
          },
        });
        if (isActive) {
          await tx.systemAlertEvent.create({
            data: {
              alertKey: definition.key,
              transition: "ACTIVATED",
              count,
              previousCount: 0,
              occurredAt: now,
            },
          });
          transitions.push({
            key: definition.key,
            transition: "ACTIVATED",
            count,
            previousCount: 0,
          });
        }
        continue;
      }

      if (!existing.active && isActive) {
        await tx.systemAlertState.update({
          where: { key: definition.key },
          data: {
            active: true,
            count,
            firstSeenAt: now,
            lastSeenAt: now,
            resolvedAt: null,
          },
        });
        await tx.systemAlertEvent.create({
          data: {
            alertKey: definition.key,
            transition: "ACTIVATED",
            count,
            previousCount: 0,
            occurredAt: now,
          },
        });
        transitions.push({
          key: definition.key,
          transition: "ACTIVATED",
          count,
          previousCount: 0,
        });
        continue;
      }

      if (existing.active && !isActive) {
        await tx.systemAlertState.update({
          where: { key: definition.key },
          data: { active: false, count: 0, lastSeenAt: now, resolvedAt: now },
        });
        await tx.systemAlertEvent.create({
          data: {
            alertKey: definition.key,
            transition: "RESOLVED",
            count: 0,
            previousCount: existing.count,
            occurredAt: now,
          },
        });
        transitions.push({
          key: definition.key,
          transition: "RESOLVED",
          count: 0,
          previousCount: existing.count,
        });
        continue;
      }

      if (existing.active && isActive) {
        await tx.systemAlertState.update({
          where: { key: definition.key },
          data: { count, lastSeenAt: now },
        });
      }
    }

    return transitions;
  });
}

/** 当前活跃告警（实时计数 + 状态表时间信息），供事件页顶部展示。 */
export async function getActiveSystemAlertStates(
  now = new Date()
): Promise<ActiveSystemAlertState[]> {
  const [counts, states] = await Promise.all([
    collectSystemAlertCounts(now),
    prisma.systemAlertState.findMany(),
  ]);
  const stateByKey = new Map(states.map((state) => [state.key, state]));
  return buildSystemAlerts(counts).map((alert) => {
    const state = stateByKey.get(alert.key);
    return {
      key: alert.key,
      label: alert.label,
      href: alert.href,
      severity: alert.severity,
      count: alert.count,
      firstSeenAt: state?.firstSeenAt ?? null,
      lastSeenAt: state?.lastSeenAt ?? null,
    };
  });
}
