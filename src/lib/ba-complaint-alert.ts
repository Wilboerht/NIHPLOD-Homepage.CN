/**
 * BA 举报通知死信扫描：
 * - 通过 BA 内部接口拉取举报通知死信队列；
 * - 有死信时向技术告警群发送提醒（供人工在 BA 工作台重试），按死信指纹冷却去重；
 * - BA 未配置时静默跳过，actor/接口异常时发送扫描失败告警。
 */
import { createHash } from "node:crypto";
import { baActorRequest } from "./ba-certificate-proxy";
import { loadBaAlertActor } from "./ba-alert-actor";
import { notifyWithCooldownAsync } from "./alert-notify";
import { SITE_URL } from "./site-url";
import { buildBaAdminLink } from "./ba-admin-link";
import { apiConsole } from "./logger";

const DEAD_LETTERS_PATH = "/api/internal/admin/complaints/dead-letters";
const ACTOR_PERMISSION = "ba:complaints:read";
const DEAD_LETTER_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export interface BaComplaintDeadLetterAlertResult {
  enabled: boolean;
  checked: number;
  alerted: boolean;
  error?: string;
}

interface DeadLetterSummary {
  id: string;
  attempts: number | null;
  lastError: string | null;
}

function enabled(): boolean {
  const raw = process.env.BA_COMPLAINT_DEAD_LETTER_ALERT_ENABLED;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
}

function nowText(now = new Date()): string {
  return now.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function safe(value: unknown, max = 200): string {
  const text = String(value ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!text) return "-";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractDeadLetters(data: unknown): { count: number; items: DeadLetterSummary[] } {
  const container = asRecord(data);
  const rawList = Array.isArray(data)
    ? data
    : [
        container?.items,
        container?.deadLetters,
        container?.rows,
        container?.list,
        container?.data,
      ].find(Array.isArray);

  const list = Array.isArray(rawList) ? rawList : [];
  const items: DeadLetterSummary[] = list.slice(0, 10).map((entry, index) => {
    const item = asRecord(entry) ?? {};
    const id = safe(item.id ?? item.complaintId ?? item.deadLetterId ?? `#${index + 1}`, 80);
    const attemptsRaw = item.attempts ?? item.retryCount ?? item.count;
    const attempts =
      typeof attemptsRaw === "number" && Number.isFinite(attemptsRaw) ? attemptsRaw : null;
    const lastErrorRaw = item.lastError ?? item.error ?? item.message;
    const lastError = lastErrorRaw ? safe(lastErrorRaw, 160) : null;
    return { id, attempts, lastError };
  });

  const totalCandidates = [
    container?.total,
    container?.count,
    container?.pending,
    container?.pendingCount,
    container?.deadLetterCount,
  ];
  const total = totalCandidates.find(
    (value): value is number => typeof value === "number" && Number.isFinite(value)
  );

  return { count: Math.max(total ?? 0, list.length), items };
}

function deadLetterFingerprint(count: number, items: readonly DeadLetterSummary[]): string {
  const parts = items.map((item) => `${item.id}:${item.attempts ?? "-"}`).sort();
  return createHash("sha256")
    .update(`${count}|${parts.join("|")}`)
    .digest("hex")
    .slice(0, 16);
}

export async function scanBaComplaintDeadLetterAlerts(
  now = new Date()
): Promise<BaComplaintDeadLetterAlertResult> {
  if (!enabled()) {
    return { enabled: false, checked: 0, alerted: false };
  }

  const actor = await loadBaAlertActor([ACTOR_PERMISSION]).catch(() => null);
  if (!actor) {
    const message =
      "未找到可用于扫描的 BA 管理员账号；请配置 BA_CERTIFICATE_ALERT_ACTOR_EMAIL（必须是 BA 已同步且具备 ba:complaints:read 权限的账号）";
    await notifyWithCooldownAsync({
      eventKey: "ba.complaint.dead_letter_scan_failed",
      ruleKey: "ba-complaint-dead-letter-scan-failed",
      count: 1,
      cooldownMs: FAILURE_COOLDOWN_MS,
      type: "admin",
      title: "BA 举报死信扫描失败",
      lines: [
        "- 错误：ACTOR_UNAVAILABLE/0",
        `- 详情：${message}`,
        `- 时间：${nowText(now)}`,
        "- 请检查 BA 扫描 actor 配置与权限",
        `- 管理端：${SITE_URL}/admin/subsites/ba`,
      ],
    });
    return { enabled: true, checked: 0, alerted: true, error: message };
  }

  let result: Awaited<ReturnType<typeof baActorRequest<unknown>>>;
  try {
    result = await baActorRequest<unknown>(actor, DEAD_LETTERS_PATH, { timeoutMs: 8000 });
  } catch (error) {
    result = {
      ok: false,
      status: 0,
      code: "SCAN_ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (!result.ok) {
    if (result.code === "NOT_CONFIGURED") {
      apiConsole.warn("[BaComplaintAlert] BA 内部 API 未配置，跳过举报死信扫描");
      return { enabled: false, checked: 0, alerted: false };
    }
    await notifyWithCooldownAsync({
      eventKey: "ba.complaint.dead_letter_scan_failed",
      ruleKey: "ba-complaint-dead-letter-scan-failed",
      count: 1,
      cooldownMs: FAILURE_COOLDOWN_MS,
      type: "admin",
      title: "BA 举报死信扫描失败",
      lines: [
        `- 错误：${safe(result.code)}/${result.status}`,
        `- 详情：${safe(result.message)}`,
        `- 时间：${nowText(now)}`,
        "- 请检查 BA 内部 API、网络与扫描 actor 权限",
        `- 管理端：${SITE_URL}/admin/subsites/ba`,
      ],
    });
    return { enabled: true, checked: 0, alerted: true, error: result.message };
  }

  const { count, items } = extractDeadLetters(result.data);
  if (count <= 0) {
    return { enabled: true, checked: 0, alerted: false };
  }

  const ruleKey = `ba-complaint-dead-letters:${deadLetterFingerprint(count, items)}`;
  await notifyWithCooldownAsync({
    eventKey: "ba.complaint.dead_letter",
    ruleKey,
    count,
    cooldownMs: DEAD_LETTER_COOLDOWN_MS,
    type: "admin",
    title: "BA 举报通知死信待处理",
    lines: [
      `- 当前死信数量：${count} 条`,
      `- 时间：${nowText(now)}`,
      ...items.map(
        (item) =>
          `- 记录 ${item.id}${
            item.attempts !== null ? ` · 重试 ${item.attempts} 次` : ""
          }${item.lastError ? ` · ${item.lastError}` : ""}`
      ),
      "- 说明：BA 举报通知发送失败后进入死信队列，请前往 BA 工作台查看并手动重试",
      `- [打开 BA 工作台](${buildBaAdminLink()}) · [查看 BA 举报](${SITE_URL}/admin/messages?source=ba)`,
    ],
  });
  return { enabled: true, checked: count, alerted: true };
}
