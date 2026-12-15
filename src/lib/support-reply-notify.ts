/**
 * 人工顾问回复后的用户触达（小程序订阅消息 + 可选短信）。
 *
 * 设计约束：
 * - 不发送回复正文/健康信息，只提示“有一条新的顾问回复”；
 * - 小程序模板未配置或用户无小程序身份时安全跳过；
 * - 短信默认关闭，需显式配置模板并开启 ADVISOR_REPLY_SMS_ENABLED；
 * - 同一会话按固定窗口节流，避免客服连发多条造成骚扰；
 * - 走 NotificationOutbox，失败由 cron 重试，不阻断回复主流程。
 */
import { prisma } from "@/lib/prisma";
import { enqueueNotification } from "@/lib/notification-outbox";
import { claimAlertWithToken, releaseAlert } from "@/lib/alert-notify";
import { SKIN_MP_CLIENT_ID } from "@/lib/miniprogram-notify";
import { apiConsole } from "@/lib/logger";

const DEFAULT_COOLDOWN_MINUTES = 10;

function cooldownMs(): number {
  const raw = Number(process.env.ADVISOR_REPLY_NOTIFY_COOLDOWN_MINUTES);
  const minutes = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_COOLDOWN_MINUTES;
  return minutes * 60 * 1000;
}

function smsEnabled(): boolean {
  return process.env.ADVISOR_REPLY_SMS_ENABLED === "true";
}

export interface AdvisorHumanReplyNotifyInput {
  conversationId: string;
  userId: string;
  replyPreview?: string | null;
  adminName?: string | null;
  occurredAt?: Date;
}

/**
 * 返回 true 表示至少入队了一个渠道；节流/模板未配置/用户无身份时返回 false。
 * 永不抛错（fail-soft）。
 */
export async function notifyAdvisorHumanReply(
  input: AdvisorHumanReplyNotifyInput
): Promise<boolean> {
  const templateId = process.env.MP_ADVISOR_TEMPLATE_REPLY;
  const enableSms = smsEnabled();
  if (!templateId && !enableSms) return false;

  const occurredAt = input.occurredAt ?? new Date();
  const [identityCount, user] = await Promise.all([
    templateId
      ? prisma.externalIdentity.count({
          where: {
            userId: input.userId,
            provider: "wechat_miniprogram",
            identityNamespace: SKIN_MP_CLIENT_ID,
          },
        })
      : 0,
    enableSms
      ? prisma.user.findUnique({ where: { id: input.userId }, select: { phone: true } })
      : null,
  ]);
  const phone = user?.phone ?? "";
  const canMiniProgram = Boolean(templateId && identityCount > 0);
  const canSms = Boolean(enableSms && /^1[3-9]\d{9}$/.test(phone));
  // 先判断可触达渠道，避免“模板已配置但用户无对应小程序身份”时白耗冷却窗口
  if (!canMiniProgram && !canSms) return false;

  const cooldown = cooldownMs();
  const ruleKey = `support-reply-notify:${input.conversationId}`;
  let claimedAt: Date | null = null;
  try {
    const claim = await claimAlertWithToken(ruleKey, 1, cooldown);
    if (!claim.claimed) return false;
    claimedAt = claim.claimedAt;
  } catch (error) {
    // 节流依赖数据库；失败时宁可发一次，也不要静默丢失触达
    apiConsole.warn("[SupportReplyNotify] 节流检查失败，继续发送:", error);
  }

  let enqueued = false;
  const idempotencyBase = `support-reply:${input.conversationId}:${occurredAt.getTime()}`;
  const payloadBase = {
    conversationId: input.conversationId,
    occurredAt: occurredAt.toISOString(),
    adminName: input.adminName ?? null,
  };

  if (canMiniProgram) {
    try {
      await enqueueNotification({
        idempotencyKey: `${idempotencyBase}:mp`,
        channel: "MINIPROGRAM",
        eventType: "support_advisor_reply",
        templateKey: "advisor_reply",
        userId: input.userId,
        payload: payloadBase,
        aggregateType: "support_conversation",
        aggregateId: input.conversationId,
      });
      enqueued = true;
    } catch (error) {
      apiConsole.warn("[SupportReplyNotify] 小程序通知入队失败:", error);
    }
  }

  if (canSms) {
    try {
      await enqueueNotification({
        idempotencyKey: `${idempotencyBase}:sms`,
        channel: "SMS",
        eventType: "support_advisor_reply",
        templateKey: "advisor_reply",
        userId: input.userId,
        recipient: { phone },
        payload: { ...payloadBase, phone },
        aggregateType: "support_conversation",
        aggregateId: input.conversationId,
      });
      enqueued = true;
    } catch (error) {
      apiConsole.warn("[SupportReplyNotify] 短信通知入队失败:", error);
    }
  }

  if (!enqueued && claimedAt) {
    await releaseAlert(ruleKey, claimedAt);
  }
  return enqueued;
}
