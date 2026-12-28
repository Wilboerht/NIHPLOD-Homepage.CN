/**
 * 企业微信机器人通知工具
 *
 * 分发规则（事件路由见 wecom-events.ts）：
 * - WECOM_BOT_WEBHOOK（综合管理群）：留言、BA 打假举报、BA 证书待审核/核发/生效/到期、审批关键节点、运营日报、共享邮箱
 * - WECOM_OPS_WEBHOOK（运营群，可选）：积分申请、兑换申请、客服转人工、运营提醒、共享邮箱、BA 打假举报（与主站留言同目标，供客服回访；不接收 BA 证书通知）
 * - WECOM_JOBS_WEBHOOK（招聘群，可选）：求职申请
 * - WECOM_ALERTS_WEBHOOK（技术告警群，可选）：系统告警、安全审计、技术失败
 * 同一 webhook 配置多次时自动去重，避免重复推送。
 */
import { apiConsole } from "@/lib/logger";
import { maskIdentifier, maskPhone } from "@/lib/mask-phone";
import { SITE_URL } from "@/lib/site-url";

interface WecomBotMessage {
  msgtype: "markdown" | "text";
  markdown?: {
    content: string;
  };
  text?: {
    content: string;
    mentioned_list?: string[];
    mentioned_mobile_list?: string[];
  };
}

export type WecomNotificationType = "admin" | "contact" | "job" | "points" | "redemption" | "ops";

/** 企业微信机器人 markdown 内容上限（字节，中文按 UTF-8 多字节计） */
export const WECOM_MARKDOWN_MAX_BYTES = 4096;

/** 按 UTF-8 字节安全截断：按码点遍历，不切断多字节字符，超出时以省略号收尾 */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const budget = Math.max(0, maxBytes - Buffer.byteLength("…", "utf8"));
  let bytes = 0;
  let result = "";
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > budget) break;
    result += char;
    bytes += size;
  }
  return `${result}…`;
}

const TYPE_LABELS: Record<WecomNotificationType, string> = {
  admin: "管理端",
  contact: "留言",
  job: "招聘",
  points: "积分申请",
  redemption: "兑换申请",
  ops: "运营",
};

/** 运营群接收的业务通知类型 */
const OPS_TYPES: ReadonlySet<WecomNotificationType> = new Set([
  "contact",
  "points",
  "redemption",
  "ops",
]);

/** webhook 目标角色：main=综合管理群，ops=运营群，jobs=招聘群，alerts=技术告警群 */
export type WecomTargetId = "main" | "ops" | "jobs" | "alerts";

export const WECOM_TARGET_IDS = [
  "main",
  "ops",
  "jobs",
  "alerts",
] as const satisfies readonly WecomTargetId[];

export const WECOM_TARGET_LABELS: Record<WecomTargetId, string> = {
  main: "综合管理群",
  ops: "运营群",
  jobs: "招聘群",
  alerts: "技术告警群",
};

export function isWecomTargetId(value: string): value is WecomTargetId {
  return (WECOM_TARGET_IDS as readonly string[]).includes(value);
}

const WECOM_TARGET_ENV_NAMES: Record<WecomTargetId, string> = {
  main: "WECOM_BOT_WEBHOOK",
  ops: "WECOM_OPS_WEBHOOK",
  jobs: "WECOM_JOBS_WEBHOOK",
  alerts: "WECOM_ALERTS_WEBHOOK",
};

export interface WecomTarget {
  id: WecomTargetId;
  url: string;
}

export interface WecomSendResult {
  success: boolean;
  error?: string;
  errorCode?: number;
  retryable?: boolean;
}

const PERMANENT_WECOM_CONFIG_ERRCODES = new Set([93000, 93004]);
const PERMANENT_WECOM_CONFIG_PATTERN =
  /webhook\s+is\s+stopped|invalid\s+webhook|webhook.*not\s+exist|not\s+configured/i;

/** 企业微信 Webhook 配置类永久错误（如机器人已停用/被移除）：重试无意义，应跳过而非制造死信 */
export function isWecomPermanentConfigError(error?: string | null, errorCode?: number | null): boolean {
  if (typeof errorCode === "number" && PERMANENT_WECOM_CONFIG_ERRCODES.has(errorCode)) return true;
  return typeof error === "string" && PERMANENT_WECOM_CONFIG_PATTERN.test(error);
}

const TARGET_CIRCUIT_COOLDOWN_MS = 30 * 60 * 1000;
const targetCircuitUntil = new Map<WecomTargetId, number>();

export function isWecomTargetCircuitOpen(id: WecomTargetId, now = Date.now()): boolean {
  const until = targetCircuitUntil.get(id);
  if (!until) return false;
  if (until <= now) {
    targetCircuitUntil.delete(id);
    return false;
  }
  return true;
}

export function resetWecomTargetCircuit(id?: WecomTargetId): void {
  if (id) targetCircuitUntil.delete(id);
  else targetCircuitUntil.clear();
}

/** 目标角色对应的环境变量，只在服务端解析；控制页只返回是否配置，不返回 URL。alerts 与 main 同 URL 时视为未配置。 */
export function getWecomTargetUrl(id: WecomTargetId): string | undefined {
  const url = process.env[WECOM_TARGET_ENV_NAMES[id]]?.trim() || undefined;
  if (!url) return undefined;
  if (id === "alerts") {
    const mainUrl = process.env.WECOM_BOT_WEBHOOK?.trim();
    if (mainUrl && mainUrl === url) return undefined;
  }
  return url;
}

export function isWecomTargetConfigured(id: WecomTargetId): boolean {
  return Boolean(getWecomTargetUrl(id));
}

export interface WecomTargetConfigState {
  configured: boolean;
  envName: string;
  /** 非敏感原因说明，供管理端提示；不返回 Webhook URL */
  reason?: string;
}

export function getWecomTargetConfigState(id: WecomTargetId): WecomTargetConfigState {
  const envName = WECOM_TARGET_ENV_NAMES[id];
  if (getWecomTargetUrl(id)) return { configured: true, envName };
  if (id === "alerts") {
    const rawAlerts = process.env.WECOM_ALERTS_WEBHOOK?.trim();
    const mainUrl = process.env.WECOM_BOT_WEBHOOK?.trim();
    if (rawAlerts && mainUrl && rawAlerts === mainUrl) {
      return {
        configured: false,
        envName,
        reason: "与综合管理群共用 Webhook，视为未配置",
      };
    }
  }
  return { configured: false, envName, reason: `未配置环境变量 ${envName}` };
}

/** 按目标角色顺序解析 webhook；同 URL 去重并保留首个角色（main 优先）。 */
export function resolveWecomTargetsForIds(ids: readonly WecomTargetId[]): WecomTarget[] {
  const targets: WecomTarget[] = [];
  for (const id of ids) {
    const url = getWecomTargetUrl(id);
    if (url && !targets.some((target) => target.url === url)) {
      targets.push({ id, url });
    }
  }
  return targets;
}

/** 解析某类通知应投递的全部目标（仅用于无 eventKey 的历史 Outbox：综合管理群兜底，其余按类型追加） */
export function resolveWecomTargets(type: WecomNotificationType): WecomTarget[] {
  const ids: WecomTargetId[] = ["main"];
  if (type === "job") ids.push("jobs");
  if (OPS_TYPES.has(type)) ids.push("ops");
  return resolveWecomTargetsForIds(ids);
}

/** 解析某类通知应投递的全部 webhook（仅用于无 eventKey 的历史 Outbox，按旧 type 规则兜底） */
export function resolveWecomWebhookUrls(type: WecomNotificationType): string[] {
  return resolveWecomTargets(type).map((t) => t.url);
}

async function postWecomMarkdown(
  webhookUrl: string,
  content: string
): Promise<WecomSendResult> {
  // 10秒超时控制，防止接口由于网络原因挂起请求
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    // 硬兜底：任何通知（含未来新增）超过 4096 字节时截断，避免 WeCom 直接拒发
    const safeContent = truncateUtf8Bytes(content, WECOM_MARKDOWN_MAX_BYTES);
    if (safeContent !== content) {
      apiConsole.warn("[WeCom] markdown 内容超过 4096 字节，已按字节截断后发送");
    }
    const message: WecomBotMessage = {
      msgtype: "markdown",
      markdown: {
        content: safeContent,
      },
    };

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(message),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    const data = await response.json();

    if (data.errcode === 0) {
      return { success: true };
    }
    const errorCode = typeof data.errcode === "number" ? data.errcode : undefined;
    const errmsg = typeof data.errmsg === "string" && data.errmsg ? data.errmsg : "企业微信通知发送失败";
    const retryable = !isWecomPermanentConfigError(errmsg, errorCode);
    apiConsole.error("企业微信通知发送失败:", data.errmsg, data.errcode);
    return {
      success: false,
      error: errorCode !== undefined ? `${errmsg} (errcode ${errorCode})` : errmsg,
      ...(errorCode !== undefined ? { errorCode } : {}),
      retryable,
    };
  } catch (error) {
    clearTimeout(timeoutId);
    apiConsole.error("企业微信通知请求异常:", error);
    const errorMsg =
      error instanceof Error
        ? error.name === "AbortError"
          ? "请求超时 (10s)"
          : error.message
        : String(error);
    return { success: false, error: errorMsg, retryable: true };
  }
}

/**
 * 发送企业微信群机器人通知
 * @param content 消息内容 (支持 Markdown)
 * @param type 通知类型，决定除综合管理群外是否追加运营群/招聘群
 */
export async function sendWecomNotification(
  content: string,
  type: WecomNotificationType = "admin"
): Promise<WecomSendResult> {
  const webhookUrls = resolveWecomWebhookUrls(type);
  if (webhookUrls.length === 0) {
    // 记录日志告警：生产环境不应静默丢失通知
    apiConsole.warn(`[WeCom] ${TYPE_LABELS[type]}机器人 Webhook 未配置，通知不会发送`);
    return { success: false, error: "WECOM_BOT_WEBHOOK not configured", retryable: false };
  }
  if (!process.env.WECOM_BOT_WEBHOOK?.trim()) {
    apiConsole.warn("[WeCom] WECOM_BOT_WEBHOOK 未配置，综合管理群将收不到通知");
  }

  const results = await Promise.all(webhookUrls.map((url) => postWecomMarkdown(url, content)));
  const errors = results
    .map((result, index) =>
      result.success ? null : `目标${index + 1}: ${result.error ?? "unknown"}`
    )
    .filter((error): error is string => error !== null);
  if (errors.length === 0) return { success: true };
  const retryable = results.some((result) => !result.success && result.retryable !== false);
  const firstErrorCode = results.find((result) => !result.success && result.errorCode !== undefined)?.errorCode;
  return {
    success: false,
    error: errors.join("; "),
    ...(firstErrorCode !== undefined ? { errorCode: firstErrorCode } : {}),
    retryable,
  };
}

/**
 * 向单个目标角色发送通知。
 * 供 Outbox 按目标独立重试使用：URL 在发送时按角色重新解析当前环境变量，
 * 避免把含密钥的 webhook 地址持久化到 Outbox payload。
 */
export async function sendWecomNotificationToTarget(
  content: string,
  target: WecomTargetId
): Promise<WecomSendResult> {
  const url = getWecomTargetUrl(target);
  if (!url) {
    return { success: false, error: `WeCom target ${target} not configured`, retryable: false };
  }
  if (isWecomTargetCircuitOpen(target)) {
    return {
      success: false,
      error: `WeCom target ${target} 临时熔断中（Webhook 已停用或配置错误）`,
      retryable: false,
    };
  }
  const result = await postWecomMarkdown(url, content);
  if (!result.success && result.retryable === false) {
    // 配置类永久错误（93004 webhook stopped / 93000 invalid 等）：熔断该目标 30 分钟，
    // 避免告警群停用后每条告警都请求一次并反复重试制造死信。
    targetCircuitUntil.set(target, Date.now() + TARGET_CIRCUIT_COOLDOWN_MS);
    apiConsole.error(`[WeCom] 目标 ${target} 连续配置错误，熔断 ${Math.round(TARGET_CIRCUIT_COOLDOWN_MS / 60000)} 分钟`, result.error);
  }
  return result;
}

/**
 * 转义 WeCom Markdown 特殊字符，防止用户输入注入链接/格式
 * 转义字符：\ ` * [ ] ( ) # + - . ! ~ > |
 */
export function escapeWecomMarkdown(text: string): string {
  return String(text).replace(/([\\`*[\]()#+\-.!~>|])/g, "\\$1");
}

/**
 * 行内动态字段转义：仅中和会破坏 Markdown 结构/构造链接的字符，
 * 保留日期、订单号、证书编号中的 `- . + #` 等正常字符。
 */
export function escapeWecomInline(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/([\\`_[\]()<>~|])/g, "\\$1");
}

/** 群消息默认脱敏手机号；设 WECOM_REDACT_PII=false 可保留完整号码（需确认群成员范围） */
function redactPiiEnabled(): boolean {
  const raw = process.env.WECOM_REDACT_PII;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
}

function displayPhone(phone: string): string {
  return redactPiiEnabled() ? maskPhone(phone) : phone;
}

function displayContactInfo(contactInfo: string): string {
  if (!redactPiiEnabled()) return contactInfo;
  const email = /^([^\s@]+)@([^\s@]+)$/.exec(contactInfo);
  if (email) {
    const local = email[1];
    return `${local.slice(0, Math.min(2, local.length))}***@${email[2]}`;
  }
  const compactPhone = contactInfo.replace(/[\s-]/g, "");
  if (/^\+?\d{7,15}$/.test(compactPhone)) return maskPhone(compactPhone);
  return maskIdentifier(contactInfo) ?? "";
}

/**
 * 格式化联系表单消息为 WeCom Markdown 格式
 */
export function formatContactToWecom(data: {
  name: string;
  phone: string;
  type?: string;
  content: string;
  location?: string;
}) {
  const lines = [
    `> **留言人**: ${escapeWecomMarkdown(data.name)}`,
    `> **咨询类型**: ${escapeWecomMarkdown(data.type || "通用")}`,
  ];

  if (data.location) {
    lines.push(`> **所在地**: ${escapeWecomMarkdown(data.location)}`);
  }
  if (data.phone) {
    lines.push(`> **手机号**: ${escapeWecomMarkdown(displayPhone(data.phone))}`);
  }

  lines.push(`> **时间**: ${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`);

  lines.push("", `[前往留言处理](${SITE_URL}/admin/messages?status=unread)`);

  // 留言最长 2000 字符（纯中文约 6000 字节），转义后可能超过 WeCom 4096 字节上限；
  // 预留头部/链接空间后截断，并引导到后台查看完整内容
  const escapedContent = escapeWecomMarkdown(data.content);
  const truncatedContent = truncateUtf8Bytes(escapedContent, 2800);
  const truncationNotice =
    truncatedContent !== escapedContent ? "\n\n（留言过长已截断，完整内容请前往后台查看）" : "";

  return `### 留言通知
${lines.join("\n")}

**留言内容**:
${truncatedContent}${truncationNotice}`;
}

/**
 * 格式化 BA 打假举报为 WeCom Markdown 格式
 */
export function formatBaComplaintToWecom(data: {
  id: string;
  channel?: string | null;
  contactInfo?: string | null;
  description: string;
  createdAt?: string | null;
  link: string;
}) {
  const lines = [
    `> **举报编号**: ${escapeWecomMarkdown(data.id.slice(0, 8))}`,
    `> **违规渠道**: ${escapeWecomMarkdown(data.channel || "未填写")}`,
    `> **联系方式**: ${escapeWecomMarkdown(data.contactInfo ? displayContactInfo(data.contactInfo) : "未填写")}`,
    `> **提交时间**: ${data.createdAt ? new Date(data.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
    "",
    `**摘要**: ${escapeWecomMarkdown(data.description.slice(0, 100))}`,
    "",
    `[查看并处理](${data.link})`,
  ];
  return `### 新打假举报\n${lines.join("\n")}`;
}

const JOB_TYPE_LABELS: Record<string, string> = {
  fulltime: "全职",
  parttime: "兼职",
  intern: "实习",
};

/**
 * 格式化职位申请信息为 WeCom Markdown 格式
 */
export function formatJobApplicationToWecom(data: {
  name: string;
  phone: string;
  position: string;
  applicationId?: string;
  jobId?: string;
  location?: string | null;
  jobType?: string | null;
  submittedAt?: Date;
}) {
  const meta: string[] = [];
  const location = data.location?.trim();
  if (location) meta.push(escapeWecomMarkdown(location));
  const jobType = data.jobType?.trim();
  if (jobType) meta.push(escapeWecomMarkdown(JOB_TYPE_LABELS[jobType] ?? jobType));
  const position = meta.length
    ? `${escapeWecomMarkdown(data.position)}（${meta.join(" · ")}）`
    : escapeWecomMarkdown(data.position);

  const query = new URLSearchParams();
  if (data.applicationId) query.set("application", data.applicationId);
  if (data.jobId) query.set("jobId", data.jobId);
  const qs = query.toString();
  const link = `${SITE_URL}/admin/applications${qs ? `?${qs}` : ""}`;
  const submittedAt = data.submittedAt ?? new Date();

  return `### 求职申请
> **申请人**: ${escapeWecomMarkdown(data.name)}
> **应聘职位**: ${position}
> **手机号**: ${escapeWecomMarkdown(displayPhone(data.phone))}
> **提交时间**: ${submittedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}

[查看简历并处理](${link})`;
}

/**
 * 格式化新积分申请（消费补录）消息为 WeCom Markdown 格式
 */
export function formatSpentApplicationToWecom(data: {
  userLabel: string;
  channel: string;
  orderNo: string;
  amountClaimed?: number | null;
  purchasedAt?: Date | null;
  submittedAt: Date;
  note?: string | null;
  /** 管理员代客填写时显示操作管理员，便于审核人识别来源 */
  onBehalfByName?: string | null;
}) {
  const lines = [
    `> **用户**: ${escapeWecomMarkdown(data.userLabel)}`,
    `> **渠道**: ${escapeWecomMarkdown(data.channel)}`,
    `> **订单号**: ${escapeWecomMarkdown(data.orderNo)}`,
  ];
  if (data.onBehalfByName) {
    lines.unshift(`> **提交方式**: 管理员代填（${escapeWecomMarkdown(data.onBehalfByName)}）`);
  }

  if (data.amountClaimed) {
    lines.push(`> **申报金额**: ¥${data.amountClaimed.toLocaleString("zh-CN")}`);
  }
  if (data.purchasedAt) {
    lines.push(
      `> **消费日期**: ${data.purchasedAt.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}`
    );
  }
  lines.push(
    `> **提交时间**: ${data.submittedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
    `> **审核链接**: [前往消费审核](${SITE_URL}/admin/spent-adjustments?status=PENDING)`
  );
  if (data.note) {
    lines.push("", "**备注**:", truncateUtf8Bytes(escapeWecomMarkdown(data.note), 1500));
  }

  return `### 积分申请
${lines.join("\n")}`;
}

/**
 * 格式化新积分兑换申请消息为 WeCom Markdown 格式
 */
export function formatRedemptionToWecom(data: {
  userLabel: string;
  productName: string;
  points: number;
  levelLabel: string;
  submittedAt: Date;
}) {
  return `### 兑换申请
> **用户**: ${escapeWecomMarkdown(data.userLabel)}
> **礼品**: ${escapeWecomMarkdown(data.productName)}
> **扣减积分**: ${data.points}
> **会员等级**: ${escapeWecomMarkdown(data.levelLabel)}
> **提交时间**: ${data.submittedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
> **履约链接**: [前往积分礼品](${SITE_URL}/admin/point-gifts?status=PENDING)`;
}
