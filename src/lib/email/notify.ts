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

const TARGET_ELIGIBLE_ROLES: Record<"main" | "ops", readonly string[]> = {
  main: ["admin", "ops", "support"],
  ops: ["ops"],
};

function resolveTargets(targets: string[], allowedRoles?: string[] | null): WecomTargetId[] {
  const roles = Array.isArray(allowedRoles) ? allowedRoles : [];
  return (["main", "ops"] as const).filter((target) => {
    if (!targets.includes(target)) return false;
    // 账号限制到具体角色时，通知目标也必须与该账号的可访问角色匹配，避免把
    // 仅限 hr/finance 等受限邮箱的内容推送到综合管理群/运营群。
    if (roles.length === 0) return true;
    return roles.some((role) => TARGET_ELIGIBLE_ROLES[target].includes(role));
  });
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\`*_{}[\]()#+\-.!|>~])/g, "\\$1");
}

function formatSender(message: NotifiableEmail): string {
  const name = message.fromName ? escapeMarkdown(message.fromName) : null;
  const address = escapeMarkdown(message.fromAddress);
  return name ? `${name} <${address}>` : address;
}

function buildContent(address: string, messages: NotifiableEmail[]): string {
  const safeAddress = escapeMarkdown(address);
  if (messages.length === 1) {
    const message = messages[0];
    const snippet = escapeMarkdown((message.snippet ?? "").slice(0, 160));
    const lines = [
      `## 新邮件 · ${safeAddress}`,
      `**发件人**：${formatSender(message)}`,
      `**主题**：${escapeMarkdown(message.subject || "（无主题）")}`,
    ];
    if (snippet) lines.push(`> ${snippet}`);
    lines.push(
      `[在控制中台查看](${SITE_URL}/admin/email?message=${encodeURIComponent(message.id)})`
    );
    return lines.join("\n");
  }

  const lines = [`## ${safeAddress} 收到 ${messages.length} 封新邮件`];
  for (const message of messages.slice(0, 8)) {
    lines.push(
      `- ${escapeMarkdown(message.subject || "（无主题）")} — ${formatSender(message)}`
    );
  }
  if (messages.length > 8) {
    lines.push(`- 其余 ${messages.length - 8} 封请在控制中台查看`);
  }
  lines.push(`[进入邮件服务](${SITE_URL}/admin/email)`);
  return lines.join("\n");
}

export async function notifyNewEmailMessages(input: {
  account: {
    id: string;
    address: string;
    notifyEnabled: boolean;
    notifyTargets: string[];
    allowedRoles?: string[] | null;
  };
  messages: NotifiableEmail[];
}): Promise<void> {
  const { account, messages } = input;
  if (!account.notifyEnabled || messages.length === 0) return;

  const targets = resolveTargets(account.notifyTargets, account.allowedRoles);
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
