/**
 * 客服 SLA 告警 + 可选超时自动恢复 AI。
 *
 * 告警口径：
 * - 待人工超时：HUMAN_REQUESTED 且尚未被接管；
 * - 已接待未读超时：HUMAN_ACTIVE 且仍有未读用户消息。
 *
 * 自动恢复 AI 默认关闭（ADVISOR_QUEUE_AUTO_RESUME_HOURS=0 或未设置），
 * 避免在无人值守时替用户改变会话状态；开启后只处理“排队很久且仍未接管”的会话。
 */
import { prisma } from "@/lib/prisma";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
  markConversationReadForAdminTx,
} from "@/lib/advisor-support";
import {
  getAdvisorHumanServiceInfo,
  getAdvisorHumanServiceOpenStart,
} from "@/lib/advisor-service-hours";
import { notifyWithCooldown } from "@/lib/alert-notify";
import {
  isSupportStateConflict,
  transitionSupportConversation,
} from "@/lib/support-conversation-state";
import { SITE_URL } from "@/lib/site-url";
import { apiConsole } from "@/lib/logger";
import { scheduleAdvisorHandoffBrief } from "@/lib/advisor-handoff-summary";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DEFAULT_HANDOFF_ALERT_MINUTES = 30;
const DEFAULT_ACTIVE_UNREAD_ALERT_MINUTES = 15;
const ALERT_COOLDOWN_MINUTES = 30;

function envPositiveInt(name: string): number | null {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.floor(raw);
}

function enabled(): boolean {
  return process.env.ADVISOR_SLA_ALERTS_ENABLED !== "false";
}

function handoffAlertMinutes(): number {
  return envPositiveInt("ADVISOR_SLA_HANDOFF_ALERT_MINUTES") ?? DEFAULT_HANDOFF_ALERT_MINUTES;
}

function activeUnreadAlertMinutes(): number {
  return (
    envPositiveInt("ADVISOR_SLA_ACTIVE_UNREAD_ALERT_MINUTES") ?? DEFAULT_ACTIVE_UNREAD_ALERT_MINUTES
  );
}

function autoResumeHours(): number {
  return envPositiveInt("ADVISOR_QUEUE_AUTO_RESUME_HOURS") ?? 0;
}

function minutesAgo(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * MINUTE);
}

function ageText(date: Date | null | undefined, now: Date): string {
  if (!date) return "-";
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / MINUTE));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

export interface SupportSlaScanResult {
  enabled: boolean;
  handoffCount: number;
  activeUnreadCount: number;
  autoResumed: number;
  alerted: boolean;
}

/**
 * 每 10 分钟由 cron 调用。告警内部按规则冷却，避免每个会话刷屏；
 * 返回结果用于日志/测试。
 */
export async function scanSupportSlaAlerts(now = new Date()): Promise<SupportSlaScanResult> {
  if (!enabled()) {
    return {
      enabled: false,
      handoffCount: 0,
      activeUnreadCount: 0,
      autoResumed: 0,
      alerted: false,
    };
  }

  const autoHours = autoResumeHours();
  let autoResumed = 0;
  if (autoHours > 0) {
    autoResumed = await autoResumeStaleHandoffs(now, autoHours);
  }

  const handoffBefore = minutesAgo(now, handoffAlertMinutes());
  const activeBefore = minutesAgo(now, activeUnreadAlertMinutes());
  const [handoffAgg, activeAgg] = await Promise.all([
    prisma.supportConversation.aggregate({
      _count: true,
      _min: { handoffRequestedAt: true },
      where: {
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.HUMAN_REQUESTED,
        assignedAdminId: null,
        handoffRequestedAt: { lt: handoffBefore },
      },
    }),
    prisma.supportMessage.groupBy({
      by: ["conversationId"],
      where: {
        senderType: "USER",
        readByAdminAt: null,
        conversation: {
          channel: ADVISOR_CHANNEL,
          status: SUPPORT_STATUS.HUMAN_ACTIVE,
        },
      },
      _min: { createdAt: true },
    }),
  ]);

  const handoffCount = handoffAgg._count;
  const overdueActive = activeAgg.filter(
    (row) => (row._min.createdAt?.getTime() ?? Number.POSITIVE_INFINITY) < activeBefore.getTime()
  );
  const activeUnreadCount = overdueActive.length;
  const oldestActiveUnreadAt =
    overdueActive.reduce<Date | null>((oldest, row) => {
      const createdAt = row._min.createdAt;
      if (!createdAt) return oldest;
      return !oldest || createdAt < oldest ? createdAt : oldest;
    }, null) ?? null;
  if (handoffCount === 0 && activeUnreadCount === 0) {
    return {
      enabled: true,
      handoffCount,
      activeUnreadCount,
      autoResumed,
      alerted: false,
    };
  }

  const lines = [
    `- 待人工超时（>${handoffAlertMinutes()} 分钟）：${handoffCount} 个${
      handoffCount > 0 ? `（最老 ${ageText(handoffAgg._min.handoffRequestedAt, now)}）` : ""
    }`,
    `- 已接待未读（>${activeUnreadAlertMinutes()} 分钟）：${activeUnreadCount} 个${
      activeUnreadCount > 0 ? `（最老 ${ageText(oldestActiveUnreadAt, now)}）` : ""
    }`,
  ];
  if (autoResumed > 0) {
    lines.push(`- 本次已自动恢复 AI：${autoResumed} 个（${autoHours} 小时未接管）`);
  }
  lines.push("", `- 工作台：${SITE_URL}/admin/customer-service`);
  lines.push(`- 检查时间：${now.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`);

  notifyWithCooldown({
    eventKey: "support.sla",
    ruleKey: "support-sla",
    count: handoffCount + activeUnreadCount,
    cooldownMs: ALERT_COOLDOWN_MINUTES * MINUTE,
    type: "ops",
    title: "客服 SLA 告警",
    lines,
  });

  return { enabled: true, handoffCount, activeUnreadCount, autoResumed, alerted: true };
}

/** 只处理未接管、排队超时的会话；接管/关闭与 AI 恢复通过 CAS 防并发。 */
async function autoResumeStaleHandoffs(now: Date, hours: number): Promise<number> {
  const humanService = getAdvisorHumanServiceInfo(now);
  // 非服务时间不自动恢复：避免清理“非服务时间留言、等待下个服务时段处理”的请求
  if (!humanService.open) return 0;
  // 服务时段刚开始不足 hours：先给客服完整的接待窗口，不立即恢复
  const openStart = getAdvisorHumanServiceOpenStart(now);
  if (openStart && now.getTime() - openStart.getTime() < hours * HOUR) return 0;
  const before = new Date(now.getTime() - hours * HOUR);
  const content = humanService.open
    ? "人工顾问暂未接入，已恢复 AI 顾问，您可以继续提问。"
    : `人工顾问暂未接入，已恢复 AI 顾问；人工服务时间为${humanService.label}，您可以继续留言。`;
  let resumed = 0;
  for (let round = 0; round < 10; round += 1) {
    const rows = await prisma.supportConversation.findMany({
      where: {
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.HUMAN_REQUESTED,
        assignedAdminId: null,
        handoffRequestedAt: { lt: before },
      },
      orderBy: { handoffRequestedAt: "asc" },
      take: 200,
      select: { id: true, stateVersion: true, userId: true },
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      try {
        await prisma.$transaction(async (tx) => {
          await transitionSupportConversation(tx, {
            conversationId: row.id,
            toStatus: SUPPORT_STATUS.AI_ACTIVE,
            fromStatuses: [SUPPORT_STATUS.HUMAN_REQUESTED],
            expectedStateVersion: row.stateVersion,
            data: { handoffRequestedAt: null, closedAt: null },
          });
          const systemMessage = await tx.supportMessage.create({
            data: {
              conversationId: row.id,
              senderType: SUPPORT_SENDER.SYSTEM,
              content,
            },
          });
          await tx.supportConversation.update({
            where: { id: row.id },
            data: {
              lastMessageAt: systemMessage.createdAt,
              // SYSTEM 自动恢复提示不计入 userUnreadCount（该计数只统计未读 ADMIN 消息）
            },
          });
          // 恢复 AI 后旧的待人工未读消息不再计入人工待办，避免旧的 adminUnreadCount 残留
          await markConversationReadForAdminTx(tx, row.id, now);
        });
        scheduleAdvisorHandoffBrief(row.id);
        resumed += 1;
      } catch (error) {
        if (!isSupportStateConflict(error)) {
          apiConsole.warn("[SupportSla] 自动恢复 AI 失败:", error);
        }
      }
    }
    if (rows.length < 200) break;
  }
  return resumed;
}
