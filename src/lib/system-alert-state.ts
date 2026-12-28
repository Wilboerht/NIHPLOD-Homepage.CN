/**
 * 系统告警生命周期采集。
 *
 * - `collectSystemAlertCounts` 只做无权限过滤的全局计数，供状态同步与事件页使用；
 * - `syncSystemAlertStates` 由 cron 周期执行，把计数变化折叠成“触发/恢复”事件；
 * - 使用 advisory lock 序列化并发同步，避免重复事件。
 */
import { prisma } from "./prisma";
import { apiConsole } from "./logger";
import { APPROVAL_EXPIRING_SOON_MS } from "./admin-approval-policy";
import { getEmailSyncAlertWhere } from "./email/sync-policy";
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
  | "notificationOutbox"
  | "emailSendJob"
>;

/** 全局计算系统告警计数（不考虑当前管理员权限）。 */
export async function collectSystemAlertCounts(
  now = new Date(),
  client: AlertCountClient = prisma
): Promise<SystemAlertCounts> {
  const expiringBefore = new Date(now.getTime() + APPROVAL_EXPIRING_SOON_MS);
  const last24h = new Date(now.getTime() - DAY_MS);
  const notificationStaleBefore = new Date(now.getTime() - 30 * 60 * 1000);

  const [
    failedAccountDeletions,
    webhookFailures,
    backchannelFailures,
    cronFailures24h,
    pendingApprovalsExpiringSoon,
    emailSyncFailures,
    notificationDead,
    notificationStale,
    emailSendFailures,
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
    client.emailAccount.count({ where: getEmailSyncAlertWhere(now) }),
    // 告警通知（alert_notification）自身的失败不计入业务通知队列积压，避免告警通道故障与系统告警
    // 互相触发形成循环；告警通道问题由告警发送状态与管理端告警配置页单独呈现。
    client.notificationOutbox.count({
      where: { status: "DEAD", eventType: { not: "alert_notification" } },
    }),
    client.notificationOutbox.count({
      where: {
        status: { in: ["PENDING", "SENDING"] },
        eventType: { not: "alert_notification" },
        createdAt: { lt: notificationStaleBefore },
        nextAttemptAt: { lte: now },
      },
    }),
    client.emailSendJob.count({
      where: { status: { in: ["FAILED", "PARTIAL", "SENT_UNPERSISTED"] } },
    }),
  ]);

  return {
    failedAccountDeletions,
    notificationFailures: notificationDead + notificationStale,
    webhookFailures: webhookFailures + backchannelFailures,
    cronFailures24h,
    pendingApprovalsExpiringSoon,
    emailSendFailures,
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
  const transitions = await prisma.$transaction(async (tx) => {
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

  // 告警恢复后清空所有管理员的“忽略”记录：下次重新触发时应再次提醒。
  const resolvedKeys = transitions
    .filter((item) => item.transition === "RESOLVED")
    .map((item) => item.key);
  if (resolvedKeys.length > 0) {
    await prisma.systemAlertDismissal
      .deleteMany({ where: { alertKey: { in: resolvedKeys } } })
      .catch((error) => {
        // 清理失败不影响状态同步：计数上升时忽略记录也会自然失效。
        apiConsole.warn("[SystemAlertState] 清理告警忽略记录失败:", error);
      });
  }

  return transitions;
}

const SYSTEM_ALERT_DISMISS_TTL_DEFAULT_DAYS = 30;

/**
 * 忽略有效期：滚动计数告警（如近 24h 失败次数）可能在恢复后重新回到相同数值，
 * 仅靠“计数不超过快照”会漏报；到期后强制重新提醒，避免永久静音。
 */
function getSystemAlertDismissTtlMs(): number {
  const configured = Number(process.env.ADMIN_SYSTEM_ALERT_DISMISS_TTL_DAYS);
  const days =
    Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : SYSTEM_ALERT_DISMISS_TTL_DEFAULT_DAYS;
  return days * 24 * 60 * 60 * 1000;
}

/**
 * 全局忽略使用固定 sentinel adminId（真实管理员 id 为 cuid/cuid2，不会冲突）。
 * 仅 owner 可写入；所有管理员读取时都会合并全局忽略规则。
 */
export const SYSTEM_ALERT_GLOBAL_ADMIN_ID = "__global__";

export type SystemAlertDismissalScope = "admin" | "global";

export interface SystemAlertDismissalRecord {
  alertKey: string;
  count: number;
  dismissedAt: Date;
  scope: SystemAlertDismissalScope;
}

function dismissAdminIdForScope(adminId: string, scope: SystemAlertDismissalScope): string {
  return scope === "global" ? SYSTEM_ALERT_GLOBAL_ADMIN_ID : adminId;
}

/** 当前管理员可见的忽略记录（个人 + 全局；可按告警 key 过滤；过期忽略自动失效）。 */
export async function listSystemAlertDismissals(
  adminId: string,
  alertKeys?: readonly string[]
): Promise<SystemAlertDismissalRecord[]> {
  try {
    const cutoff = new Date(Date.now() - getSystemAlertDismissTtlMs());
    const rows = await prisma.systemAlertDismissal.findMany({
      where: {
        adminId: { in: [adminId, SYSTEM_ALERT_GLOBAL_ADMIN_ID] },
        dismissedAt: { gte: cutoff },
        ...(alertKeys && alertKeys.length > 0 ? { alertKey: { in: [...alertKeys] } } : {}),
      },
      select: { adminId: true, alertKey: true, count: true, dismissedAt: true },
      orderBy: { dismissedAt: "desc" },
    });
    return rows.map((row) => ({
      alertKey: row.alertKey,
      count: row.count,
      dismissedAt: row.dismissedAt,
      scope: row.adminId === SYSTEM_ALERT_GLOBAL_ADMIN_ID ? "global" : "admin",
    }));
  } catch (error) {
    // 迁移未执行/表不可用时保持“全部提醒”而不是让整页 500（宁可多提醒）。
    apiConsole.warn("[SystemAlertState] 读取告警忽略记录失败:", error);
    return [];
  }
}

/** 记录/更新忽略状态；count 为忽略时的告警计数快照。 */
export async function dismissSystemAlerts(
  adminId: string,
  alerts: readonly SystemAlert[],
  scope: SystemAlertDismissalScope = "admin"
): Promise<number> {
  if (alerts.length === 0) return 0;
  const now = new Date();
  const targetAdminId = dismissAdminIdForScope(adminId, scope);
  await prisma.$transaction(
    alerts.map((alert) =>
      prisma.systemAlertDismissal.upsert({
        where: { adminId_alertKey: { adminId: targetAdminId, alertKey: alert.key } },
        create: {
          adminId: targetAdminId,
          alertKey: alert.key,
          count: alert.count,
          dismissedAt: now,
        },
        update: { count: alert.count, dismissedAt: now },
      })
    )
  );
  return alerts.length;
}

/** 恢复单个告警提醒；返回是否确有忽略记录被删除。 */
export async function restoreSystemAlert(
  adminId: string,
  alertKey: string,
  scope: SystemAlertDismissalScope = "admin"
): Promise<boolean> {
  const result = await prisma.systemAlertDismissal.deleteMany({
    where: { adminId: dismissAdminIdForScope(adminId, scope), alertKey },
  });
  return result.count > 0;
}

/** 恢复某个范围（个人/全局）的全部告警提醒；返回删除的忽略记录数。 */
export async function restoreAllSystemAlerts(
  adminId: string,
  scope: SystemAlertDismissalScope = "admin"
): Promise<number> {
  const result = await prisma.systemAlertDismissal.deleteMany({
    where: { adminId: dismissAdminIdForScope(adminId, scope) },
  });
  return result.count;
}

const SYSTEM_ALERT_EVENT_RETENTION_DEFAULT_DAYS = 180;

/** 清理过期告警生命周期事件（保留触发/恢复历史窗口）。 */
export async function cleanupSystemAlertEvents(now = new Date()): Promise<number> {
  const configured = Number(process.env.ADMIN_SYSTEM_ALERT_EVENT_RETENTION_DAYS);
  const retentionDays =
    Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : SYSTEM_ALERT_EVENT_RETENTION_DEFAULT_DAYS;
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const result = await prisma.systemAlertEvent.deleteMany({
    where: { occurredAt: { lt: cutoff } },
  });
  return result.count;
}

/** 清理已过期（超过忽略有效期）的忽略记录，避免历史行无限保留。 */
export async function cleanupSystemAlertDismissals(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - getSystemAlertDismissTtlMs());
  const result = await prisma.systemAlertDismissal.deleteMany({
    where: { dismissedAt: { lt: cutoff } },
  });
  return result.count;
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
