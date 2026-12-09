import { notifyOperationalEvent } from "./alert-notify";
import { levelDisplay } from "./membership";
import { SITE_URL } from "./site-url";
import { escapeWecomMarkdown } from "./wecom";

export interface SupportHandoffNotifyInput {
  conversationId: string;
  userId: string;
  userLabel: string;
  membershipLevel?: string | null;
  handoffAt: Date;
}

/** 用户请求/触发转人工后通知综合群与运营群；无 PII 手机号。 */
export function notifySupportHandoff(input: SupportHandoffNotifyInput): void {
  const dedupeKey = `support-handoff:${input.conversationId}:${input.handoffAt.getTime()}`;
  notifyOperationalEvent({
    eventKey: "support.handoff",
    idempotencyKey: dedupeKey,
    type: "ops",
    title: "客服转人工请求",
    lines: [
      `- 用户：${escapeWecomMarkdown(input.userLabel || input.userId)}`,
      `- 会员等级：${escapeWecomMarkdown(levelDisplay(input.membershipLevel))}`,
      `- 会话：${escapeWecomMarkdown(input.conversationId)}`,
      `- 时间：${input.handoffAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
      `- 管理端：${SITE_URL}/admin/customer-service?status=HUMAN_REQUESTED`,
    ],
    ruleKey: dedupeKey,
  });
}
