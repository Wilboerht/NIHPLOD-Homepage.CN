import { deliverWecomNotification } from "@/lib/wecom-delivery";
import { truncateUtf8Bytes, type WecomTargetId } from "@/lib/wecom";
import { SITE_URL } from "@/lib/site-url";

export interface NotifiableEmail {
  id: string;
  subject: string;
  fromName: string | null;
  fromAddress: string;
  snippet: string | null;
  receivedAt: Date;
}

function resolveTargets(targets: string[]): WecomTargetId[] {
  return targets.some((target) => target === "main" || target === "ops") ? ["ops"] : [];
}

function formatSender(message: NotifiableEmail): string {
  return message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress;
}

function buildContent(address: string, messages: NotifiableEmail[]): string {
  if (messages.length === 1) {
    const message = messages[0];
    const snippet = (message.snippet ?? "").slice(0, 160);
    const lines = [
      `## 新邮件 · ${address}`,
      `**发件人**：${formatSender(message)}`,
      `**主题**：${message.subject || "（无主题）"}`,
    ];
    if (snippet) lines.push(`> ${snippet}`);
    lines.push(
      `[在控制中台查看](${SITE_URL}/admin/email?message=${encodeURIComponent(message.id)})`
    );
    return lines.join("\n");
  }

  const lines = [`## ${address} 收到 ${messages.length} 封新邮件`];
  for (const message of messages.slice(0, 8)) {
    lines.push(`- ${message.subject || "（无主题）"} — ${formatSender(message)}`);
  }
  if (messages.length > 8) {
    lines.push(`- 其余 ${messages.length - 8} 封请在控制中台查看`);
  }
  lines.push(`[进入邮件服务](${SITE_URL}/admin/email)`);
  return lines.join("\n");
}

export async function notifyNewEmailMessages(input: {
  account: { id: string; address: string; notifyEnabled: boolean; notifyTargets: string[] };
  messages: NotifiableEmail[];
}): Promise<void> {
  const { account, messages } = input;
  if (!account.notifyEnabled || messages.length === 0) return;

  const targets = resolveTargets(account.notifyTargets);
  if (targets.length === 0) return;

  const maxId = messages.reduce(
    (max, message) => (message.receivedAt > max ? message.receivedAt : max),
    messages[0].receivedAt
  );
  const content = truncateUtf8Bytes(buildContent(account.address, messages), 3800);

  await deliverWecomNotification({
    content,
    type: "ops",
    eventKey: "email.received",
    idempotencyKey: `email.received:${account.id}:${maxId.toISOString()}:${messages.length}`,
    eventType: "email_received",
    aggregateType: "email_account",
    aggregateId: account.id,
    targetAllowlist: targets,
    enqueueWhenUnconfigured: true,
  });
}
