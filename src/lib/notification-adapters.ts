/**
 * NotificationOutbox 渠道适配器。
 * 统一返回可重试/可跳过分类，worker 据此决定 PENDING/SKIPPED/DEAD。
 */
import { sendSMS, type SMSTemplate } from "@/lib/sms";
import {
  sendSpentAdjustmentReviewMessage,
  sendSpentAdjustmentSubmittedMessage,
  sendWechatTemplateMessage,
  sendWechatLifecycleTemplateMessage,
  type SendTemplateMessageResult,
  type SkinLifecycleTemplateType,
} from "@/lib/wechat-template";
import { sendMiniprogramSubscribeMessage } from "@/lib/wechat";
import { resolveMiniprogramCredentials } from "@/lib/miniprogram-clients";
import { POINTS_MP_CLIENT_ID, SKIN_MP_CLIENT_ID } from "@/lib/miniprogram-notify";
import {
  isWecomTargetId,
  resolveWecomTargets,
  sendWecomNotification,
  sendWecomNotificationToTarget,
  type WecomNotificationType,
} from "@/lib/wecom";
import {
  getWecomEventAllowedTargets,
  getWecomEventDefinition,
  isWecomEventKey,
} from "@/lib/wecom-events";
import {
  getWecomEventTargetState,
  getWecomRouteOverrides,
  resolveWecomEventTargets,
} from "@/lib/wecom-routing";
import { prisma } from "@/lib/prisma";

export interface NotificationOutboxJob {
  id: string;
  channel: "SMS" | "WECHAT_TEMPLATE" | "MINIPROGRAM" | "WECOM";
  eventType: string;
  userId: string | null;
  recipient: unknown;
  templateKey: string | null;
  payload: unknown;
}

export interface NotificationSendResult {
  ok: boolean;
  skipped?: boolean;
  retryable?: boolean;
  error?: string;
  providerMessageId?: string;
  deferredUntil?: Date;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return record(parsed);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : String(value);
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function formatWxTime(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

function formatWxDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}年${get("month")}月${get("day")}日 ${get("hour")}:${get("minute")}`;
}

const PERMANENT_WECHAT_ERROR_CODES = new Set([
  40001, 40003, 40013, 40037, 40125, 40164, 41002, 41004, 42001, 43101, 47003,
]);

function permanentWechatError(code: number | undefined): boolean {
  return code !== undefined && PERMANENT_WECHAT_ERROR_CODES.has(code);
}

function nonRetryable(message: string): boolean {
  // 配置/凭证类错误（含 SMS_PROVIDER_NOT_CONFIGURED 等英文错误码）重试无意义；
  // isv.SIGN/TEMPLATE/BLACK_KEY/MOBILE_NUMBER 为阿里云永久性业务错误（签名/模板/黑名单/号码），
  // 其余厂商错误默认仍可重试，避免把临时故障误判为永久失败。
  return /未配置|模板|not configured|未绑定|无小程序身份|未订阅|NOT_CONFIGURED|PROVIDER_INVALID|isv\.(?:SIGN|TEMPLATE|BLACK_KEY|MOBILE_NUMBER)/i.test(
    message
  );
}

async function sendSmsJob(job: NotificationOutboxJob): Promise<NotificationSendResult> {
  const phone = str(record(job.recipient).phone) || str(record(job.payload).phone);
  if (!phone) return { ok: false, skipped: true, error: "缺少手机号快照" };

  const payload = record(job.payload);
  const key = job.templateKey ?? job.eventType;
  let template: SMSTemplate;
  let params: Record<string, string>;

  /** 安全类通知使用 payload 中的操作时间；缺失/非法时回退当前时间 */
  const payloadTime = (() => {
    const parsed = new Date(str(payload.time) || Date.now());
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  })();

  switch (key) {
    case "spent_review_undo":
    case "spent_review_result":
      template = "SPENT_REVIEW";
      params = {
        result:
          str(payload.status) === "UNDONE"
            ? "已撤销待复核"
            : str(payload.status) === "APPROVED"
              ? "已通过"
              : "未通过",
      };
      break;
    case "spent_submitted":
      template = "SPENT_SUBMITTED";
      params = { orderNo: str(payload.orderNo) };
      break;
    case "security_action":
      template = "SECURITY_ACTION";
      params = {
        action: truncate(str(payload.action) || "账户安全信息变更", 20),
        time: formatWxTime(payloadTime),
      };
      break;
    case "password_changed":
      template = "PASSWORD_RESET";
      params = { time: formatWxTime(payloadTime) };
      break;
    case "admin_password_reset":
      template = "ADMIN_PASSWORD_RESET";
      params = { time: formatWxTime(payloadTime) };
      break;
    case "phone_changed":
      template = "PHONE_CHANGED";
      params = { time: formatWxTime(payloadTime) };
      break;
    case "account_deleted": {
      template = "ACCOUNT_DELETED";
      const deletedAt = new Date(str(payload.deletedAt));
      params = {
        time: Number.isNaN(deletedAt.getTime())
          ? formatWxTime(new Date())
          : formatWxTime(deletedAt),
      };
      break;
    }
    case "account_deletion_reminder": {
      template = "ACCOUNT_DELETION_REMINDER";
      const scheduledAt = new Date(str(payload.scheduledAt));
      params = {
        time: Number.isNaN(scheduledAt.getTime())
          ? formatWxTime(new Date())
          : formatWxTime(scheduledAt),
      };
      break;
    }
    case "advisor_reply":
      template = "ADVISOR_REPLY";
      params = { time: formatWxTime(payloadTime) };
      break;
    case "redemption_status":
      template = "REDEMPTION_STATUS";
      params = {
        product: truncate(str(payload.productName) || "积分礼品", 20),
        status: truncate(str(payload.statusLabel) || "状态更新", 20),
      };
      break;
    default:
      return { ok: false, skipped: true, error: `未支持的短信模板：${key}` };
  }

  const result = await sendSMS({ phone, template, params });
  if (result.success) return { ok: true, providerMessageId: result.messageId };
  const error = result.error ?? "短信发送失败";
  const retryable = result.retryable ?? !nonRetryable(error);
  return {
    ok: false,
    skipped: !retryable,
    retryable,
    error,
  };
}

function wechatFailure(
  result: SendTemplateMessageResult,
  fallback: string
): NotificationSendResult {
  const configOrTokenError =
    result.error?.code === "WECHAT_TOKEN_ERROR" || result.error?.code === "CONFIG_ERROR";
  const permanent = configOrTokenError || permanentWechatError(result.error?.providerCode);
  const error = result.error?.message ?? fallback;
  const retryable = !permanent && !nonRetryable(error);
  return { ok: false, skipped: !retryable, retryable, error };
}

async function sendWechatJob(job: NotificationOutboxJob): Promise<NotificationSendResult> {
  if (!job.userId) return { ok: false, skipped: true, error: "缺少用户 ID" };
  const payload = record(job.payload);
  const key = job.templateKey ?? job.eventType;

  if (key === "spent_review_result" || key === "spent_review_undo") {
    const result = await sendSpentAdjustmentReviewMessage({
      userId: job.userId,
      status:
        str(payload.status) === "UNDONE"
          ? "UNDONE"
          : str(payload.status) === "APPROVED"
            ? "APPROVED"
            : "REJECTED",
      orderNo: str(payload.orderNo),
      reviewAmount: typeof payload.reviewAmount === "number" ? payload.reviewAmount : undefined,
      reviewNote: typeof payload.reviewNote === "string" ? payload.reviewNote : undefined,
    });
    if (result.sent) return { ok: true };
    if (result.reason) return { ok: false, skipped: true, error: result.reason };
    return wechatFailure(result, "微信模板消息未发送");
  }

  if (key === "spent_submitted") {
    const result = await sendSpentAdjustmentSubmittedMessage({
      userId: job.userId,
      orderNo: str(payload.orderNo),
    });
    if (result.sent) return { ok: true };
    if (result.reason) return { ok: false, skipped: true, error: result.reason };
    return wechatFailure(result, "微信模板消息未发送");
  }

  if (key === "skin_report_ready") {
    const score = Number(payload.score);
    const primaryConcern = str(payload.primaryConcern);
    const reportUrl = str(payload.reportUrl);
    if (!Number.isFinite(score) || !primaryConcern || !reportUrl) {
      return { ok: false, skipped: true, error: "测肤报告通知参数不完整" };
    }
    const result = await sendWechatTemplateMessage({
      userId: job.userId,
      score,
      primaryConcern,
      reportUrl,
    });
    if (result.sent) return { ok: true };
    if (result.reason) return { ok: false, skipped: true, error: result.reason };
    return wechatFailure(result, "测肤报告模板消息未发送");
  }

  if (key === "skin_retest_reminder" || key.startsWith("lifecycle_") || key === "season_change") {
    const templateType: SkinLifecycleTemplateType =
      key === "skin_retest_reminder" ? "retest" : (key as SkinLifecycleTemplateType);
    const result = await sendWechatLifecycleTemplateMessage({
      templateType,
      userId: job.userId,
      reportUrl: str(payload.reportUrl),
      feedbackUrl: str(payload.feedbackUrl),
      recommendUrl: str(payload.recommendUrl),
      productName: str(payload.productName),
      season: str(payload.season),
    });
    if (result.sent) return { ok: true };
    if (result.reason) return { ok: false, skipped: true, error: result.reason };
    return wechatFailure(result, "生命周期模板消息未发送");
  }

  return { ok: false, skipped: true, error: `未支持的微信模板：${key}` };
}

async function sendMiniprogramJob(job: NotificationOutboxJob): Promise<NotificationSendResult> {
  if (!job.userId) return { ok: false, skipped: true, error: "缺少用户 ID" };
  const payload = record(job.payload);
  const key = job.templateKey ?? job.eventType;

  let templateId: string | undefined;
  let page: string;
  let data: Record<string, { value: string }>;

  switch (key) {
    case "redemption_shipped":
      templateId = process.env.MP_POINTS_TEMPLATE_SHIPPED;
      page = "pages/records/records";
      data = {
        thing1: { value: truncate(str(payload.productName), 20) },
        character_string2: { value: truncate(str(payload.waybillNo) || "-", 32) },
        thing3: { value: "顺丰速运" },
      };
      break;
    case "spent_review_undo":
    case "spent_review_result":
      templateId = process.env.MP_POINTS_TEMPLATE_SPENT_REVIEW;
      page = "pages/spent-adjustments/spent-adjustments";
      data = {
        date1: { value: formatWxDate(new Date()) },
        thing2: {
          value:
            str(payload.status) === "UNDONE"
              ? "已撤销待复核"
              : str(payload.status) === "APPROVED"
                ? "已通过"
                : "未通过",
        },
      };
      break;
    case "spent_submitted":
      templateId = process.env.MP_POINTS_TEMPLATE_SPENT_SUBMITTED;
      page = "pages/spent-adjustments/spent-adjustments";
      data = {
        date1: { value: formatWxDate(new Date()) },
        thing2: { value: "已提交待审核" },
      };
      break;
    case "advisor_reply": {
      templateId = process.env.MP_ADVISOR_TEMPLATE_REPLY;
      const conversationId = str(payload.conversationId);
      const basePage = process.env.MP_ADVISOR_CHAT_PAGE || "pages/advisor/advisor";
      page = conversationId
        ? `${basePage}${basePage.includes("?") ? "&" : "?"}conversationId=${encodeURIComponent(conversationId)}`
        : basePage;
      const occurredAt = new Date(str(payload.occurredAt) || Date.now());
      data = {
        thing1: { value: "护肤顾问回复" },
        thing2: { value: truncate("您有一条新的顾问回复", 20) },
        time3: {
          value: formatWxTime(Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt),
        },
      };
      break;
    }
    case "redemption_status":
      templateId = process.env.MP_POINTS_TEMPLATE_REDEMPTION_STATUS;
      page = "pages/records/records";
      data = {
        thing1: { value: truncate(str(payload.productName) || "积分礼品", 20) },
        thing2: { value: truncate(str(payload.statusLabel) || "状态更新", 20) },
        date3: { value: formatWxDate(new Date()) },
      };
      break;
    case "skin_report_ready": {
      templateId = process.env.MP_SKIN_TEMPLATE_REPORT_READY;
      const sessionId = str(payload.sessionId);
      page = sessionId
        ? `pages/result/result?sessionId=${encodeURIComponent(sessionId)}`
        : "pages/index/index";
      data = {
        thing1: { value: "AI 肤质分析报告" },
        thing2: { value: "报告已生成，点击查看" },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    }
    case "skin_retest_reminder":
      templateId = process.env.MP_SKIN_TEMPLATE_RETEST_REMINDER;
      page = "pages/index/index";
      data = {
        thing1: { value: "AI 肤质复测提醒" },
        thing2: { value: "距上次测肤已28天，建议复测了解现状" },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    case "lifecycle_day1": {
      templateId = process.env.MP_SKIN_TEMPLATE_LIFECYCLE_DAY1;
      const sessionId = str(payload.sessionId);
      page = sessionId
        ? `pages/result/result?sessionId=${encodeURIComponent(sessionId)}`
        : "pages/index/index";
      data = {
        thing1: { value: "AI 测肤报告回顾" },
        thing2: { value: "查看您的报告与护理建议" },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    }
    case "lifecycle_day3": {
      templateId = process.env.MP_SKIN_TEMPLATE_LIFECYCLE_DAY3;
      const sessionId = str(payload.sessionId);
      page = sessionId
        ? `pages/result/result?sessionId=${encodeURIComponent(sessionId)}`
        : "pages/index/index";
      data = {
        thing1: { value: "专属护肤建议" },
        thing2: { value: truncate(str(payload.productName) || "查看您的护肤建议", 20) },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    }
    case "lifecycle_day7": {
      templateId = process.env.MP_SKIN_TEMPLATE_LIFECYCLE_DAY7;
      const sessionId = str(payload.sessionId);
      page = sessionId
        ? `pages/result/result?sessionId=${encodeURIComponent(sessionId)}`
        : "pages/index/index";
      data = {
        thing1: { value: "使用反馈邀请" },
        thing2: { value: "欢迎分享您的使用感受" },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    }
    case "season_change":
      templateId = process.env.MP_SKIN_TEMPLATE_SEASON_CHANGE;
      page = "pages/index/index";
      data = {
        thing1: { value: truncate(`${str(payload.season) || "换季"}护肤提醒`, 20) },
        thing2: { value: "查看当季护肤建议" },
        time3: { value: formatWxTime(new Date()) },
      };
      break;
    default:
      return { ok: false, skipped: true, error: `未支持的小程序模板：${key}` };
  }

  if (!templateId) return { ok: false, skipped: true, error: "小程序模板未配置" };
  const mpClientId =
    key === "advisor_reply" ||
    key.startsWith("skin_") ||
    key.startsWith("lifecycle_") ||
    key === "season_change"
      ? SKIN_MP_CLIENT_ID
      : POINTS_MP_CLIENT_ID;
  const credentials = resolveMiniprogramCredentials(mpClientId);
  if (!credentials) return { ok: false, skipped: true, error: "小程序凭证未配置" };

  const identities = await prisma.externalIdentity.findMany({
    where: {
      userId: job.userId,
      provider: "wechat_miniprogram",
      identityNamespace: mpClientId,
    },
    select: { subjectId: true },
  });
  if (identities.length === 0) {
    return { ok: false, skipped: true, error: "用户无小程序身份" };
  }

  let lastError = "小程序订阅消息未发送";
  for (const identity of identities) {
    const result = await sendMiniprogramSubscribeMessage({
      openid: identity.subjectId,
      templateId,
      page,
      data,
      credentials,
    });
    if (result.ok) return { ok: true };
    if (result.errcode === 40003) {
      lastError = "openid 不属于当前小程序";
      continue;
    }
    const retryable = !permanentWechatError(result.errcode);
    return {
      ok: false,
      skipped: !retryable,
      retryable,
      error: `${result.errcode ?? "?"} ${result.errmsg ?? ""}`.trim() || lastError,
    };
  }
  return { ok: false, skipped: true, error: lastError };
}

async function sendWecomJob(job: NotificationOutboxJob): Promise<NotificationSendResult> {
  const payload = record(job.payload);
  const content = str(payload.content);
  if (!content) return { ok: false, skipped: true, error: "缺少 WeCom 内容" };
  const target = str(payload.target);
  const eventKey = str(payload.eventKey);
  const wecomType = (str(payload.wecomType) || "admin") as WecomNotificationType;
  const eventDefinition = isWecomEventKey(eventKey) ? getWecomEventDefinition(eventKey) : null;

  const isPermanentResult = (result: {
    success: boolean;
    error?: string;
    retryable?: boolean;
  }): boolean =>
    !result.success &&
    (result.retryable === false || nonRetryable(result.error ?? ""));

  const sendToTargets = async (
    targets: Array<{ id: Parameters<typeof sendWecomNotificationToTarget>[1] }>
  ) => {
    const results = await Promise.all(
      targets.map((routedTarget) => sendWecomNotificationToTarget(content, routedTarget.id))
    );
    const failures = results.filter((result) => !result.success);
    const errors = failures
      .map((result) => result.error ?? "WeCom 发送失败")
      .filter(Boolean);
    if (errors.length === 0) return { ok: true as const };
    const permanent = failures.every(isPermanentResult);
    return {
      ok: false as const,
      skipped: permanent,
      retryable: !permanent,
      error: errors.join("; "),
    };
  };

  // 新记录按目标角色只重试失败的群，避免其他群重复接收。
  // 历史无 target 记录：带 eventKey 的按当前事件路由重新解析；没有 eventKey 的才走旧 type 规则。
  if (!target) {
    if (isWecomEventKey(eventKey)) {
      const routing = await resolveWecomEventTargets(eventKey, wecomType);
      if (routing.targets.length === 0) {
        return {
          ok: false,
          skipped: true,
          error: routing.suppressed ? "通知已按路由静音/关闭" : "未配置可投递目标",
        };
      }
      return sendToTargets(routing.targets);
    }
    // 历史 BA 证书 Outbox 记录可能没有 eventKey，用 eventType 兜底禁止进入运营群
    if (job.eventType === "ba_certificate") {
      const legacyTargets = resolveWecomTargets(wecomType).filter((item) => item.id !== "ops");
      if (legacyTargets.length === 0) {
        return { ok: false, skipped: true, error: "未配置可投递目标" };
      }
      return sendToTargets(legacyTargets);
    }
  }

  if (isWecomTargetId(target)) {
    if (eventDefinition && !getWecomEventAllowedTargets(eventDefinition).includes(target)) {
      return { ok: false, skipped: true, error: "该事件不允许投递到此目标群" };
    }
    if (!eventDefinition && job.eventType === "ba_certificate" && target === "ops") {
      return { ok: false, skipped: true, error: "BA 证书通知不投递运营群" };
    }
    if (eventDefinition && isWecomEventKey(eventKey)) {
      const targetState = getWecomEventTargetState(
        eventKey,
        target,
        await getWecomRouteOverrides()
      );
      if (targetState && !targetState.enabled) {
        if (targetState.source === "muted" && targetState.mutedUntil) {
          return {
            ok: false,
            deferredUntil: new Date(targetState.mutedUntil),
            error: "通知已按路由临时静音",
          };
        }
        return { ok: false, skipped: true, error: "通知已按路由关闭" };
      }
    }
    const result = await sendWecomNotificationToTarget(content, target);
    if (result.success) return { ok: true };
    const permanent = isPermanentResult(result);
    return {
      ok: false,
      skipped: permanent,
      retryable: !permanent,
      error: result.error ?? "WeCom 发送失败",
    };
  }

  const result = await sendWecomNotification(content, wecomType);
  if (result.success) return { ok: true };
  const permanent = isPermanentResult(result);
  return {
    ok: false,
    skipped: permanent,
    retryable: !permanent,
    error: result.error ?? "WeCom 发送失败",
  };
}

export async function dispatchNotificationOutbox(
  job: NotificationOutboxJob
): Promise<NotificationSendResult> {
  switch (job.channel) {
    case "SMS":
      return sendSmsJob(job);
    case "WECHAT_TEMPLATE":
      return sendWechatJob(job);
    case "MINIPROGRAM":
      return sendMiniprogramJob(job);
    case "WECOM":
      return sendWecomJob(job);
  }
}
