/**
 * BA 证书企业微信通知：
 * - 核发成功：立即通知运营群，走告警历史与 Outbox 重试；
 * - 每日扫描：生效当天提醒 + 30/7/1 天到期与已过期汇总提醒。
 *
 * 扫描通过主站内部 API 使用签名 actor（必须是 BA 已同步的真实管理员），
 * 不依赖 BA 侧额外推送；BA 未配置时静默跳过，上游异常进入扫描失败告警。
 */
import { createHash } from "node:crypto";
import { baCertificateRequest } from "./ba-certificate-proxy";
import type {
  BaCertificateAdmin,
  BaCertificateListItem,
  BaCertificateListData,
} from "./ba-certificates";
import { prisma } from "./prisma";
import { hasAdminPermission } from "./admin-permissions";
import { notifyOperationalEvent, notifyWithCooldown } from "./alert-notify";
import { getStatusLabel } from "./admin-status";
import { getUtc8DateKey } from "./timezone";
import { SITE_URL } from "./site-url";
import { apiConsole } from "./logger";

const LIST_PATH = "/api/internal/admin/certificates";
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const EXPIRY_REMINDER_COOLDOWN_MS = 7 * DAY_MS;
const FAILURE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
/** 只提醒最近 30 天内过期的证书，避免历史证书每天重复刷屏 */
const EXPIRED_LOOKBACK_DAYS = 30;
const ADMIN_LIST_PATH = "/admin/subsites/ba/certificates";

const ACTOR_PERMISSION = "ba:certificates:read";

/**
 * 扫描 actor 必须是 BA 已同步的真实管理员（BA 会按 actor 的本地影账号校验权限）。
 * 优先 BA_CERTIFICATE_ALERT_ACTOR_EMAIL，其次 BA_CERTIFICATE_ALERT_ACTOR_ID，
 * 未配置时回退到最早的 ACTIVE owner；都不满足则返回 null，扫描失败会告警。
 */
async function loadScanActor(): Promise<BaCertificateAdmin | null> {
  const configuredEmail = process.env.BA_CERTIFICATE_ALERT_ACTOR_EMAIL?.trim();
  const configuredId = process.env.BA_CERTIFICATE_ALERT_ACTOR_ID?.trim();
  const where = {
    status: "ACTIVE" as const,
    deletedAt: null,
    anonymizedAt: null,
    ...(configuredId
      ? { id: configuredId }
      : configuredEmail
        ? { email: { equals: configuredEmail, mode: "insensitive" as const } }
        : { role: "owner" as const }),
  };

  const admin = await prisma.admin.findFirst({
    where,
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, name: true, role: true, permissions: true },
  });
  if (!admin) return null;

  const actor: BaCertificateAdmin = {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    role: admin.role,
    permissionOverrides: admin.permissions,
  };
  const canReadCertificates = hasAdminPermission(actor, ACTOR_PERMISSION);
  const canAccessBa =
    hasAdminPermission(actor, "ba:access") || hasAdminPermission(actor, "ba:admin");
  if (!canReadCertificates || !canAccessBa) return null;
  return actor;
}

export interface BaCertificateAlertResult {
  enabled: boolean;
  checked: number;
  alerted: boolean;
  error?: string;
}

function enabled(): boolean {
  const raw = process.env.BA_CERTIFICATE_ALERT_ENABLED;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
}

function safe(value: string | null | undefined): string {
  // 结构化字段不转义 Markdown，避免把日期/证书编号中的 - 转成 \-
  return (
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ") || "-"
  );
}

function nowText(now = new Date()): string {
  return now.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function dayKey(value: string | null | undefined): string | null {
  const key = value?.slice(0, 10);
  return key && /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : null;
}

function dayKeyToMs(value: string | null | undefined): number | null {
  const key = dayKey(value);
  if (!key) return null;
  const ms = Date.parse(`${key}T00:00:00+08:00`);
  return Number.isFinite(ms) ? ms : null;
}

function certificateLine(cert: BaCertificateListItem, extra?: string): string {
  const label = cert.companyName || cert.shopName || cert.certNumber;
  return `- ${safe(cert.certNumber)} · ${safe(label)}${
    extra ? ` · ${extra}` : ""
  } · 有效期 ${safe(cert.startDate)} ~ ${safe(cert.endDate)} · [查看](${adminLink(cert)})`;
}

function expiryFingerprint(
  groups: readonly { label: string; rows: readonly BaCertificateListItem[] }[]
): string {
  const parts = groups
    .flatMap(({ label, rows }) =>
      rows.map((item) => `${label}:${item.certNumber}:${dayKey(item.endDate) ?? item.endDate}`)
    )
    .sort();
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

function adminLink(cert?: BaCertificateListItem): string {
  const suffix = cert ? `?q=${encodeURIComponent(cert.certNumber)}` : "";
  return `${SITE_URL}${ADMIN_LIST_PATH}${suffix}`;
}

/** 证书核发成功后立即通知；幂等键由审批/操作 idempotencyKey 保证 */
export function notifyBaCertificateIssued(
  data: Partial<BaCertificateListItem> | null | undefined,
  idempotencyKey: string
): void {
  if (!enabled()) return;
  const certNumber = data?.certNumber?.trim();
  if (!certNumber) return;

  const statusLabel = data?.displayStatus
    ? getStatusLabel("baCertificate", data.displayStatus)
    : "已签发";
  const lines = [
    `- 证书编号：${safe(certNumber)}`,
    `- 企业/店铺：${safe(data?.companyName)} / ${safe(data?.shopName)}`,
    `- 有效期：${safe(data?.startDate)} ~ ${safe(data?.endDate)}`,
    `- 当前状态：${safe(statusLabel)}`,
    `- 管理端：${adminLink(data as BaCertificateListItem)}`,
  ];

  notifyOperationalEvent({
    eventKey: "ba.certificate.issued",
    idempotencyKey: `ba-certificate-issued:${certNumber}:${idempotencyKey}`,
    type: "ops",
    title: "BA 证书已核发",
    lines,
    ruleKey: `ba-certificate-issued:${certNumber}`,
  });
}

/** 证书新提报或修改后重新提交：进入待审核，默认投递综合管理群 */
export function notifyBaCertificatePendingReview(
  data: Partial<BaCertificateListItem> | null | undefined,
  idempotencyKey: string,
  submitter?: string | null
): void {
  if (!enabled()) return;
  const certNumber = data?.certNumber?.trim();
  if (!certNumber) return;

  const statusLabel = data?.displayStatus
    ? getStatusLabel("baCertificate", data.displayStatus)
    : "待审核";
  const lines = [
    `- 证书编号：${safe(certNumber)}`,
    `- 企业/店铺：${safe(data?.companyName)} / ${safe(data?.shopName)}`,
    `- 有效期：${safe(data?.startDate)} ~ ${safe(data?.endDate)}`,
    ...(submitter ? [`- 提交人：${safe(submitter)}`] : []),
    `- 当前状态：${safe(statusLabel)}`,
    `- 管理端：${adminLink(data as BaCertificateListItem)}`,
  ];

  notifyOperationalEvent({
    eventKey: "ba.certificate.pending_review",
    idempotencyKey: `ba-certificate-pending-review:${certNumber}:${idempotencyKey}`,
    type: "ops",
    title: "BA 证书待审核",
    lines,
    ruleKey: `ba-certificate-pending-review:${certNumber}`,
  });
}

async function fetchAllCertificates(): Promise<
  | { ok: true; items: BaCertificateListItem[] }
  | { ok: false; code: string; status: number; message: string }
> {
  const actor = await loadScanActor();
  if (!actor) {
    return {
      ok: false,
      code: "ACTOR_UNAVAILABLE",
      status: 0,
      message:
        "未找到可用于扫描的 BA 管理员账号；请配置 BA_CERTIFICATE_ALERT_ACTOR_EMAIL（必须是 BA 已同步且具备证书查看权限的账号）",
    };
  }

  apiConsole.info(`[BaCertificateAlert] 使用扫描 actor: ${actor.email} (${actor.id})`);
  const items: BaCertificateListItem[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await baCertificateRequest<BaCertificateListData>(actor, LIST_PATH, {
      query: { page, pageSize: PAGE_SIZE, status: "ALL" },
      timeoutMs: 8000,
    });
    if (!result.ok) {
      return { ok: false, code: result.code, status: result.status, message: result.message };
    }
    const pageItems = Array.isArray(result.data?.items) ? result.data.items : [];
    items.push(...pageItems);
    // 不假设 BA 严格遵守 pageSize 上限：按 total / 空页判断结束
    if (pageItems.length === 0 || items.length >= (result.data?.total ?? 0)) break;
  }
  return { ok: true, items };
}

export async function scanBaCertificateAlerts(now = new Date()): Promise<BaCertificateAlertResult> {
  if (!enabled()) {
    return { enabled: false, checked: 0, alerted: false };
  }

  let fetched: Awaited<ReturnType<typeof fetchAllCertificates>>;
  try {
    fetched = await fetchAllCertificates();
  } catch (error) {
    fetched = {
      ok: false,
      code: "SCAN_ERROR",
      status: 0,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (!fetched.ok) {
    if (fetched.code === "NOT_CONFIGURED") {
      apiConsole.warn("[BaCertificateAlert] BA 内部 API 未配置，跳过证书扫描");
      return { enabled: false, checked: 0, alerted: false };
    }
    apiConsole.warn("[BaCertificateAlert] BA 证书列表不可用", {
      code: fetched.code,
      status: fetched.status,
    });
    notifyWithCooldown({
      eventKey: "ba.certificate.scan_failed",
      ruleKey: "ba-certificate-scan-failed",
      count: 1,
      cooldownMs: FAILURE_COOLDOWN_MS,
      type: "ops",
      title: "BA 证书扫描失败",
      lines: [
        `- 错误：${fetched.code}/${fetched.status}`,
        `- 详情：${safe(fetched.message)}`,
        `- 时间：${nowText(now)}`,
        "- 请检查 BA 内部 API、网络与签名 actor 权限",
        `- 管理端：${SITE_URL}${ADMIN_LIST_PATH}`,
      ],
    });
    return { enabled: true, checked: 0, alerted: true, error: fetched.message };
  }

  const items = fetched.items;
  const todayKey = getUtc8DateKey(now);
  const todayMs = dayKeyToMs(todayKey);
  if (todayMs === null) {
    return { enabled: true, checked: items.length, alerted: false };
  }

  // 生效：今天开始。即使当天同时有核发通知，也保留"已生效"作为独立节点；
  // BA 工作台直接核发的证书同样能覆盖到。
  const activated = items.filter(
    (item) => item.displayStatus === "ISSUED" && dayKey(item.startDate) === todayKey
  );

  const expiring30: BaCertificateListItem[] = [];
  const expiring7: BaCertificateListItem[] = [];
  const expiring1: BaCertificateListItem[] = [];
  const expired: BaCertificateListItem[] = [];
  const seen = new Set<string>();

  const pushExpired = (item: BaCertificateListItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    expired.push(item);
  };

  for (const item of items) {
    const endMs = dayKeyToMs(item.endDate);
    if (item.displayStatus === "EXPIRED") {
      if (endMs !== null) {
        const daysLeft = Math.round((endMs - todayMs) / DAY_MS);
        if (daysLeft >= -EXPIRED_LOOKBACK_DAYS) pushExpired(item);
      }
      continue;
    }
    if (item.displayStatus !== "ISSUED") continue;
    if (endMs === null) continue;
    const daysLeft = Math.round((endMs - todayMs) / DAY_MS);
    if (daysLeft < 0) {
      if (daysLeft >= -EXPIRED_LOOKBACK_DAYS) pushExpired(item);
      continue;
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (daysLeft <= 1) expiring1.push(item);
    else if (daysLeft <= 7) expiring7.push(item);
    else if (daysLeft <= 30) expiring30.push(item);
  }

  const totalExpiring = expiring30.length + expiring7.length + expiring1.length + expired.length;
  let alerted = false;

  if (activated.length > 0) {
    notifyWithCooldown({
      eventKey: "ba.certificate.activated",
      ruleKey: `ba-certificate-activated:${todayKey}`,
      count: activated.length,
      cooldownMs: EXPIRY_COOLDOWN_MS,
      type: "ops",
      title: "BA 证书已生效",
      lines: [
        `- 今日生效：${activated.length} 张`,
        `- 时间：${nowText(now)}`,
        ...activated.slice(0, 10).map((item) => certificateLine(item)),
        activated.length > 10 ? `- 其余 ${activated.length - 10} 张省略` : "",
        `- 管理端：${SITE_URL}${ADMIN_LIST_PATH}`,
      ].filter(Boolean),
    });
    alerted = true;
  }

  if (totalExpiring > 0) {
    const section = (label: string, rows: BaCertificateListItem[]) => {
      if (rows.length === 0) return [];
      return [
        `**${label}：${rows.length} 张**`,
        ...rows.slice(0, 5).map((item) => certificateLine(item)),
        rows.length > 5 ? `- 其余 ${rows.length - 5} 张省略` : "",
      ].filter(Boolean);
    };

    notifyWithCooldown({
      eventKey: "ba.certificate.expiry",
      ruleKey: `ba-certificate-expiry:v2:${expiryFingerprint([
        { label: "30", rows: expiring30 },
        { label: "7", rows: expiring7 },
        { label: "1", rows: expiring1 },
        { label: "expired", rows: expired },
      ])}`,
      count: totalExpiring,
      cooldownMs: EXPIRY_REMINDER_COOLDOWN_MS,
      type: "ops",
      title: "BA 证书到期提醒",
      lines: [
        `- 检查时间：${nowText(now)}`,
        "- 说明：同一批证书 7 天内只提醒一次；到期状态变化后会重新提醒",
        "",
        ...section("30 天内到期", expiring30),
        ...section("7 天内到期", expiring7),
        ...section("1 天内到期", expiring1),
        ...section("已过期", expired),
        `- 管理端：${SITE_URL}${ADMIN_LIST_PATH}`,
      ],
    });
    alerted = true;
  }

  return { enabled: true, checked: items.length, alerted };
}
