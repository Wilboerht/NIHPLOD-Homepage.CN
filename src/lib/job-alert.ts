/**
 * 招聘待办提醒：仅有待办需要处理时才发送到招聘群，避免无人处理时仍然每日刷屏。
 */
import { prisma } from "./prisma";
import { apiConsole } from "./logger";
import { notifyWithCooldown } from "./alert-notify";
import { SITE_URL } from "./site-url";
import { getUtc8DayRange } from "./audit-integrity";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const STALE_PENDING_HOURS = 24;
const STALE_PENDING_MS = STALE_PENDING_HOURS * HOUR;
const COOLDOWN_MS = 20 * HOUR;

function ageText(date: Date | null | undefined, now: Date): string {
  if (!date) return "-";
  const minutes = Math.floor(Math.max(0, now.getTime() - date.getTime()) / (60 * 1000));
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

export async function sendJobPendingReminder(now = new Date()): Promise<void> {
  const today = getUtc8DayRange(now);
  const staleBefore = new Date(now.getTime() - STALE_PENDING_MS);
  const threeDaysBefore = new Date(now.getTime() - 3 * DAY);

  const [staleAgg, agedCount, todayInterviews] = await Promise.all([
    prisma.jobApplication.aggregate({
      _count: true,
      _min: { createdAt: true },
      where: { status: "pending", createdAt: { lt: staleBefore } },
    }),
    prisma.jobApplication.count({
      where: { status: "pending", createdAt: { lt: threeDaysBefore } },
    }),
    prisma.jobInterview.count({
      where: {
        result: "PENDING",
        scheduledAt: { gte: today.fromAt, lt: today.toAt },
      },
    }),
  ]);

  const staleCount = staleAgg._count;
  if (staleCount === 0 && todayInterviews === 0) return;

  notifyWithCooldown({
    eventKey: "job.pending_reminder",
    ruleKey: `job-pending-reminder:${today.day}`,
    count: staleCount + todayInterviews,
    cooldownMs: COOLDOWN_MS,
    type: "job",
    title: `招聘待办提醒（${today.day}）`,
    lines: [
      `- 统计日期：${today.day}`,
      `- 待处理申请超过 ${STALE_PENDING_HOURS} 小时：${staleCount} 份${
        staleCount > 0 ? `（最老 ${ageText(staleAgg._min.createdAt, now)}）` : ""
      }`,
      `- 超过 3 天未处理：${agedCount} 份`,
      `- 今日待面试：${todayInterviews} 场`,
      "",
      `[前往招聘管理](${SITE_URL}/admin/applications?status=pending)`,
    ],
    targetAllowlist: ["jobs"],
  });

  apiConsole.info(`[JobAlert] 招聘待办提醒已生成: ${today.day}`);
}
