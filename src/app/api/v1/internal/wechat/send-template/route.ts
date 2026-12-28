/**
 * 内部 API v1：代子站发送微信模板消息。
 * 报告完成通知保持原有参数兼容；生命周期与复测通过 templateType 显式路由。
 */
import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  verifyInternalApiSignature,
  canonicalizeQuery,
  isProjectAllowed,
  isTimestampValid,
  checkAndRecordNonce,
  hashRequestBody,
} from "@/lib/internal-api";
import {
  notifySkinLifecycleMessage,
  notifySkinReportReady,
  notifySkinRetestReminderResult,
} from "@/lib/skin-notify";
import { apiConsole } from "@/lib/logger";
import { readInternalApiBody } from "@/lib/request-body";
import { sendTemplateSchema } from "./schema";

const ALLOWED_PROJECTS = ["advisor"] as const;

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "default", { maxRequests: 60, windowMs: 60 * 1000 });
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
        { status: 429 }
      );
    }

    const key = request.headers.get("x-internal-api-key");
    const signature = request.headers.get("x-internal-api-signature");
    const timestampHeader = request.headers.get("x-internal-api-timestamp");
    const nonce = request.headers.get("x-internal-api-nonce");
    if (!key || !signature || !timestampHeader || !nonce) {
      return NextResponse.json(
        { success: false, error: { code: "MISSING_AUTH", message: "缺少鉴权头" } },
        { status: 401 }
      );
    }

    const timestamp = parseInt(timestampHeader, 10);
    if (Number.isNaN(timestamp) || !isTimestampValid(timestamp)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_TIMESTAMP", message: "请求时间戳无效或已过期" } },
        { status: 401 }
      );
    }

    const bodyText = await readInternalApiBody(request);
    const bodyHash = await hashRequestBody(bodyText);
    const path = "/api/v1/internal/wechat/send-template";
    const config = verifyInternalApiSignature(
      key,
      signature,
      "POST",
      path,
      timestamp,
      nonce,
      bodyHash,
      { query: canonicalizeQuery(new URL(request.url).search) }
    );
    if (!config) {
      apiConsole.warn(`[InternalApiV1] 签名验证失败，key: ${key}, ip: ${ip}`);
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "签名验证失败" } },
        { status: 401 }
      );
    }
    if (!isProjectAllowed(config, ALLOWED_PROJECTS)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN_PROJECT", message: "该密钥无权访问此端点" } },
        { status: 403 }
      );
    }
    if (!(await checkAndRecordNonce(nonce))) {
      return NextResponse.json(
        { success: false, error: { code: "REPLAY_ATTACK", message: "重复的请求 nonce" } },
        { status: 401 }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_JSON", message: "请求体不是合法 JSON" } },
        { status: 400 }
      );
    }
    const parsed = sendTemplateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: "参数错误", details: parsed.error.issues },
        },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const headerDedupeKey = request.headers.get("x-notification-dedupe-key")?.slice(0, 180);
    const dedupeKey = input.dedupeKey ?? headerDedupeKey ?? undefined;
    if (input.templateType === "report_ready") {
      const result = await notifySkinReportReady({
        userId: input.userId,
        score: input.score!,
        primaryConcern: input.primaryConcern!,
        reportUrl: input.reportUrl!,
        sessionId: input.sessionId,
        dedupeKey,
      });
      if (!result.success) {
        return NextResponse.json(
          { success: false, error: result.error },
          { status: result.error?.code === "NOTIFICATION_ENQUEUE_ERROR" ? 503 : 500 }
        );
      }
      return NextResponse.json({
        success: true,
        data: {
          sent: result.sent,
          accepted: result.accepted,
          queued: result.queued,
          deliveryIds: result.deliveryIds,
          reason: result.reason,
        },
      });
    }

    const result =
      input.templateType === "retest"
        ? await notifySkinRetestReminderResult({
            userId: input.userId,
            lastTestAt: input.lastTestAt,
            dedupeKey,
          })
        : await notifySkinLifecycleMessage({
            templateType: input.templateType,
            userId: input.userId,
            dedupeKey,
            sessionId: input.sessionId,
            userName: input.userName,
            score: input.score,
            reportUrl: input.reportUrl,
            feedbackUrl: input.feedbackUrl,
            recommendUrl: input.recommendUrl,
            productName: input.productName,
            season: input.season,
          });
    return NextResponse.json({
      success: true,
      data: {
        accepted: result.accepted,
        queued: result.deliveryIds.length,
        deliveryIds: result.deliveryIds,
      },
    });
  } catch (error) {
    apiConsole.error("[InternalApiV1] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } },
      { status: 500 }
    );
  }
}
