import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { enqueueNotificationWithResult } from "@/lib/notification-outbox";
import { SKIN_MP_CLIENT_ID } from "@/lib/miniprogram-notify";

export interface SkinReportNotifyInput {
  userId: string;
  score: number;
  primaryConcern: string;
  reportUrl: string;
  sessionId?: string;
  dedupeKey?: string;
}

export interface SkinReportNotifyResult {
  success: boolean;
  accepted: boolean;
  sent: boolean;
  queued: number;
  deliveryIds: string[];
  reason?: string;
  error?: {
    code: string;
    message: string;
  };
}

function reportEventId(input: SkinReportNotifyInput): string {
  return createHash("sha256")
    .update(`${input.userId}:${input.dedupeKey || input.sessionId || input.reportUrl}`)
    .digest("hex")
    .slice(0, 32);
}

export async function notifySkinReportReady(
  input: SkinReportNotifyInput
): Promise<SkinReportNotifyResult> {
  const [user, miniProgramIdentityCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: input.userId },
      select: { wechatOpenId: true, status: true },
    }),
    prisma.externalIdentity.count({
      where: {
        userId: input.userId,
        provider: "wechat_miniprogram",
        identityNamespace: SKIN_MP_CLIENT_ID,
      },
    }),
  ]);

  const active = user?.status === "ACTIVE";
  const officialTemplateConfigured = Boolean(process.env.WECHAT_TEMPLATE_ID?.trim());
  const miniProgramTemplateConfigured = Boolean(process.env.MP_SKIN_TEMPLATE_REPORT_READY?.trim());
  const canOfficialAccount = Boolean(active && user.wechatOpenId && officialTemplateConfigured);
  const canMiniProgram = Boolean(
    active && miniProgramIdentityCount > 0 && miniProgramTemplateConfigured
  );
  const eventId = reportEventId(input);
  const jobs: Promise<unknown>[] = [];
  let officialDeliveryId = "";
  let miniProgramDeliveryId = "";

  if (canOfficialAccount) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-report:${eventId}:wechat`,
        channel: "WECHAT_TEMPLATE",
        eventType: "skin_report_ready",
        templateKey: "skin_report_ready",
        userId: input.userId,
        recipient: { userId: input.userId },
        payload: {
          score: input.score,
          primaryConcern: input.primaryConcern,
          reportUrl: input.reportUrl,
        },
        aggregateType: "skin_report",
        aggregateId: input.sessionId ?? eventId,
      }).then((result) => {
        officialDeliveryId = result.id;
      })
    );
  }

  if (canMiniProgram) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-report:${eventId}:mp`,
        channel: "MINIPROGRAM",
        eventType: "skin_report_ready",
        templateKey: "skin_report_ready",
        userId: input.userId,
        recipient: { userId: input.userId },
        payload: { sessionId: input.sessionId ?? null },
        aggregateType: "skin_report",
        aggregateId: input.sessionId ?? eventId,
      }).then((result) => {
        miniProgramDeliveryId = result.id;
      })
    );
  }

  const outcomes = await Promise.allSettled(jobs);
  const deliveryIds = [officialDeliveryId, miniProgramDeliveryId].filter(Boolean);
  const failed = outcomes.find((outcome) => outcome.status === "rejected");
  if (failed) {
    return {
      success: false,
      accepted: deliveryIds.length > 0,
      sent: false,
      queued: deliveryIds.length,
      deliveryIds,
      error: {
        code:
          deliveryIds.length > 0
            ? "PARTIAL_NOTIFICATION_ENQUEUE_ERROR"
            : "NOTIFICATION_ENQUEUE_ERROR",
        message:
          failed.status === "rejected" && failed.reason instanceof Error
            ? failed.reason.message
            : String(failed.status === "rejected" ? failed.reason : "通知入队失败"),
      },
    };
  }

  const queued = deliveryIds.length;
  const reason = !active
    ? "用户账户不可用"
    : !user?.wechatOpenId
      ? "用户未绑定微信"
      : !officialTemplateConfigured
        ? "公众号模板未配置"
        : undefined;
  return {
    success: true,
    accepted: queued > 0,
    sent: false,
    queued,
    deliveryIds,
    ...(reason ? { reason } : {}),
  };
}

export interface SkinNotifyResult {
  accepted: boolean;
  deliveryIds: string[];
}

export async function notifySkinRetestReminderResult(params: {
  userId: string;
  lastTestAt?: string | null;
  dedupeKey?: string;
}): Promise<SkinNotifyResult> {
  const officialTemplateConfigured = Boolean(
    process.env.WECHAT_TEMPLATE_ID_RETEST_REMINDER?.trim()
  );
  const miniProgramTemplateConfigured = Boolean(
    process.env.MP_SKIN_TEMPLATE_RETEST_REMINDER?.trim()
  );
  if (!officialTemplateConfigured && !miniProgramTemplateConfigured) {
    return { accepted: false, deliveryIds: [] };
  }
  const [user, identityCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: params.userId },
      select: { status: true, wechatOpenId: true },
    }),
    prisma.externalIdentity.count({
      where: {
        userId: params.userId,
        provider: "wechat_miniprogram",
        identityNamespace: SKIN_MP_CLIENT_ID,
      },
    }),
  ]);
  const active = user?.status === "ACTIVE";
  // 缺少 lastTestAt 时不能按“今天”生成 key，否则每日 cron 会重复提醒；
  // 退化为稳定档期键 unknown，至少保证同一用户同一提醒只入队一次。
  const cycle = params.lastTestAt ?? params.dedupeKey ?? "unknown";
  const jobs: Array<Promise<{ id: string; created: boolean }>> = [];
  const idempotencyKey = params.dedupeKey ?? `${params.userId}:${cycle}`;

  if (active && officialTemplateConfigured && user.wechatOpenId) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-retest:${params.userId}:${idempotencyKey}:official`,
        channel: "WECHAT_TEMPLATE",
        eventType: "skin_retest_reminder",
        templateKey: "skin_retest_reminder",
        userId: params.userId,
        recipient: { userId: params.userId },
        payload: {},
        aggregateType: "skin_retest",
        aggregateId: cycle,
      })
    );
  }
  if (active && miniProgramTemplateConfigured && identityCount > 0) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-retest:${params.userId}:${idempotencyKey}:mp`,
        channel: "MINIPROGRAM",
        eventType: "skin_retest_reminder",
        templateKey: "skin_retest_reminder",
        userId: params.userId,
        recipient: { userId: params.userId },
        payload: {},
        aggregateType: "skin_retest",
        aggregateId: cycle,
      })
    );
  }
  const enqueued = await Promise.all(jobs);
  return {
    accepted: enqueued.length > 0,
    deliveryIds: enqueued.map((result) => result.id),
  };
}

export async function notifySkinRetestReminder(params: {
  userId: string;
  lastTestAt?: string | null;
  dedupeKey?: string;
}): Promise<boolean> {
  return (await notifySkinRetestReminderResult(params)).accepted;
}

export type SkinLifecycleTemplateType =
  "lifecycle_day1" | "lifecycle_day3" | "lifecycle_day7" | "season_change";

const LIFECYCLE_TEMPLATE_ENV: Record<SkinLifecycleTemplateType, string> = {
  lifecycle_day1: "MP_SKIN_TEMPLATE_LIFECYCLE_DAY1",
  lifecycle_day3: "MP_SKIN_TEMPLATE_LIFECYCLE_DAY3",
  lifecycle_day7: "MP_SKIN_TEMPLATE_LIFECYCLE_DAY7",
  season_change: "MP_SKIN_TEMPLATE_SEASON_CHANGE",
};

const OFFICIAL_LIFECYCLE_TEMPLATE_ENV: Record<SkinLifecycleTemplateType, string> = {
  lifecycle_day1: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY1",
  lifecycle_day3: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY3",
  lifecycle_day7: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY7",
  season_change: "WECHAT_TEMPLATE_ID_SEASON_CHANGE",
};

export interface SkinLifecycleNotifyInput {
  templateType: SkinLifecycleTemplateType;
  userId: string;
  dedupeKey?: string;
  sessionId?: string;
  userName?: string;
  score?: number;
  reportUrl?: string;
  feedbackUrl?: string;
  recommendUrl?: string;
  productName?: string;
  season?: string;
}

export async function notifySkinLifecycleMessage(
  input: SkinLifecycleNotifyInput
): Promise<SkinNotifyResult> {
  const miniProgramTemplateConfigured = Boolean(
    process.env[LIFECYCLE_TEMPLATE_ENV[input.templateType]]?.trim()
  );
  const officialTemplateConfigured = Boolean(
    process.env[OFFICIAL_LIFECYCLE_TEMPLATE_ENV[input.templateType]]?.trim()
  );
  if (!miniProgramTemplateConfigured && !officialTemplateConfigured) {
    return { accepted: false, deliveryIds: [] };
  }
  const [user, identityCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: input.userId },
      select: { status: true, wechatOpenId: true },
    }),
    prisma.externalIdentity.count({
      where: {
        userId: input.userId,
        provider: "wechat_miniprogram",
        identityNamespace: SKIN_MP_CLIENT_ID,
      },
    }),
  ]);
  const active = user?.status === "ACTIVE";
  // 缺少 sessionId/dedupeKey 时用事件属性+当日作为稳定周期，避免所有生命周期事件
  // 共享 `current` key 导致 7 天保留窗口内后续合法通知被静默去重。
  const dayKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const fallbackEvent = [input.season, input.productName].filter(Boolean).join(":") || "event";
  const cycle = input.sessionId ?? input.dedupeKey ?? `${fallbackEvent}:${dayKey}`;
  const idempotencyKey = input.dedupeKey ?? cycle;
  const jobs: Array<Promise<{ id: string; created: boolean }>> = [];
  const payload = {
    sessionId: input.sessionId ?? null,
    reportUrl: input.reportUrl ?? null,
    feedbackUrl: input.feedbackUrl ?? null,
    recommendUrl: input.recommendUrl ?? null,
    productName: input.productName ?? null,
    season: input.season ?? null,
  };

  if (active && officialTemplateConfigured && user.wechatOpenId) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-lifecycle:${input.templateType}:${input.userId}:${idempotencyKey}:official`,
        channel: "WECHAT_TEMPLATE",
        eventType: input.templateType,
        templateKey: input.templateType,
        userId: input.userId,
        recipient: { userId: input.userId },
        payload,
        aggregateType: "skin_lifecycle",
        aggregateId: cycle,
      })
    );
  }
  if (active && miniProgramTemplateConfigured && identityCount > 0) {
    jobs.push(
      enqueueNotificationWithResult({
        idempotencyKey: `skin-lifecycle:${input.templateType}:${input.userId}:${idempotencyKey}:mp`,
        channel: "MINIPROGRAM",
        eventType: input.templateType,
        templateKey: input.templateType,
        userId: input.userId,
        recipient: { userId: input.userId },
        payload,
        aggregateType: "skin_lifecycle",
        aggregateId: cycle,
      })
    );
  }
  const enqueued = await Promise.all(jobs);
  return {
    accepted: enqueued.length > 0,
    deliveryIds: enqueued.map((result) => result.id),
  };
}
