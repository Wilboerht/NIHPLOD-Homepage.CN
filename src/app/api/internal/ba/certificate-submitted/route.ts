import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  canonicalizeQuery,
  checkAndRecordNonce,
  hashRequestBody,
  isProjectAllowed,
  isTimestampValid,
  verifyInternalApiSignature,
} from "@/lib/internal-api";
import { readInternalApiBody } from "@/lib/request-body";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  buildBaCertificatePendingReviewMessage,
  isBaCertificateAlertEnabled,
} from "@/lib/ba-certificate-message";
import { enqueueWecomNotification } from "@/lib/wecom-delivery";
import { recordAlertSent } from "@/lib/notification-audit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ALLOWED_PROJECTS = ["ba"] as const;
const PATH = "/api/internal/ba/certificate-submitted";

const bodySchema = z.object({
  certificateId: z.string().min(1).max(64),
  certNumber: z.string().min(1).max(64),
  companyName: z.string().max(200).nullable().optional(),
  shopName: z.string().max(200).nullable().optional(),
  startDate: z.string().max(32).nullable().optional(),
  endDate: z.string().max(32).nullable().optional(),
  submittedBy: z.string().max(100).nullable().optional(),
  createdAt: z.string().max(64).nullable().optional(),
  /** 本次提交唯一标识（修改后重新提交时须变化，否则会被 Outbox 幂等去重） */
  submissionId: z.string().min(1).max(128).optional(),
});

function jsonError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * BA → 主站：证书新提报通知
 * POST /api/internal/ba/certificate-submitted
 *
 * 走通知 Outbox：eventKey 复用 ba.certificate.pending_review，
 * 默认投递综合管理群；BA 重试同一证书不会重复入队。
 */
export async function POST(request: NextRequest) {
  const ip = getClientIP(request);
  const limit = await rateLimit(`ba-certificate-notify-${ip}`, "default", {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (!limit.success) {
    return jsonError("RATE_LIMITED", "请求过于频繁", 429);
  }

  const key = request.headers.get("x-internal-api-key");
  const signature = request.headers.get("x-internal-api-signature");
  const timestampHeader = request.headers.get("x-internal-api-timestamp");
  const nonce = request.headers.get("x-internal-api-nonce");
  if (!key || !signature || !timestampHeader || !nonce) {
    return jsonError("MISSING_AUTH", "缺少鉴权头", 401);
  }

  const timestamp = parseInt(timestampHeader, 10);
  if (Number.isNaN(timestamp) || !isTimestampValid(timestamp)) {
    return jsonError("INVALID_TIMESTAMP", "请求时间戳无效或已过期", 401);
  }

  let bodyText: string;
  try {
    bodyText = await readInternalApiBody(request);
  } catch {
    return jsonError("INVALID_REQUEST", "请求体读取失败", 400);
  }

  const config = verifyInternalApiSignature(
    key,
    signature,
    "POST",
    PATH,
    timestamp,
    nonce,
    await hashRequestBody(bodyText),
    { query: canonicalizeQuery(new URL(request.url).search) }
  );
  if (!config) {
    apiConsole.warn(`[BaCertificateNotify] 签名验证失败 key=${key} ip=${ip}`);
    return jsonError("UNAUTHORIZED", "签名验证失败", 401);
  }
  if (!isProjectAllowed(config, ALLOWED_PROJECTS)) {
    return jsonError("FORBIDDEN_PROJECT", "该项目无权访问此端点", 403);
  }
  if (!(await checkAndRecordNonce(nonce))) {
    return jsonError("REPLAY_ATTACK", "重复请求 nonce", 401);
  }

  let parsed;
  try {
    parsed = bodySchema.safeParse(JSON.parse(bodyText));
  } catch {
    return jsonError("INVALID_JSON", "请求体不是合法 JSON", 400);
  }
  if (!parsed.success) {
    return jsonError("INVALID_PARAMS", "请求参数无效", 400);
  }

  if (!isBaCertificateAlertEnabled()) {
    return NextResponse.json(
      { success: true, data: { queued: false, skipped: true, duplicated: false } },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const hasWebhook = Boolean(
    process.env.WECOM_BOT_WEBHOOK?.trim() || process.env.WECOM_OPS_WEBHOOK?.trim()
  );
  if (!hasWebhook) {
    apiConsole.error("[BaCertificateNotify] 未配置企业微信 Webhook，无法发送通知");
    return jsonError("NOTIFICATION_NOT_CONFIGURED", "企业微信通知渠道未配置", 503);
  }

  const message = buildBaCertificatePendingReviewMessage({
    certNumber: parsed.data.certNumber,
    companyName: parsed.data.companyName,
    shopName: parsed.data.shopName,
    startDate: parsed.data.startDate,
    endDate: parsed.data.endDate,
    submittedBy: parsed.data.submittedBy,
    source: "BA 工作台",
  });
  if (!message) {
    return jsonError("INVALID_PARAMS", "证书编号无效", 400);
  }

  const submissionSuffix = parsed.data.submissionId ? `:${parsed.data.submissionId}` : "";
  const idempotencyKey = `ba-certificate-pending-review:${parsed.data.certNumber}:${parsed.data.certificateId}${submissionSuffix}`;
  const content = [`## ${message.title}`, "", ...message.lines].join("\n");

  let enqueued;
  try {
    enqueued = await enqueueWecomNotification({
      content,
      type: "ops",
      eventKey: "ba.certificate.pending_review",
      idempotencyKey,
      eventType: "ba_certificate",
      aggregateType: "ba_certificate",
      aggregateId: parsed.data.certificateId,
    });
  } catch (error) {
    apiConsole.error("[BaCertificateNotify] 企业微信通知入队失败", { error });
    return jsonError("WECOM_FAILED", "企业微信通知入队失败", 502);
  }

  if (enqueued.targets.length === 0) {
    if (enqueued.suppressed) {
      await recordAlertSent({
        title: message.title,
        type: "ops",
        eventKey: "ba.certificate.pending_review",
        ruleKey: idempotencyKey,
        lines: message.lines,
        delivery: "suppressed",
        idempotencyKey,
      });
      return NextResponse.json(
        {
          success: true,
          data: { queued: false, suppressed: true, duplicated: false },
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    return jsonError("NOTIFICATION_NOT_CONFIGURED", "企业微信通知渠道未配置", 503);
  }

  if (enqueued.created) {
    await recordAlertSent({
      title: message.title,
      type: "ops",
      eventKey: "ba.certificate.pending_review",
      ruleKey: idempotencyKey,
      lines: message.lines,
      delivery: "queued",
      idempotencyKey,
      targets: enqueued.targets,
    });
  }

  return NextResponse.json(
    {
      success: true,
      data: { queued: true, duplicated: !enqueued.created },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
