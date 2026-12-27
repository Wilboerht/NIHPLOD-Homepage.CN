import { NextRequest, NextResponse } from "next/server";
import {
  canonicalizeQuery,
  checkAndRecordNonce,
  hashRequestBody,
  isProjectAllowed,
  isTimestampValid,
  verifyInternalApiSignature,
} from "@/lib/internal-api";

export const dynamic = "force-dynamic";

const PATH = "/api/v1/internal/wechat/notification-availability";
const ALLOWED_PROJECTS = ["advisor"] as const;

/**
 * 内部接口：返回测肤通知各主题在主站是否已配置可用渠道（小程序订阅模板或公众号模板）。
 * 供子站通知偏好页按真实配置展示/禁用主题，避免用户开关在未配置模板时形同虚设。
 */
export async function GET(request: NextRequest) {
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
  const config = verifyInternalApiSignature(
    key,
    signature,
    "GET",
    PATH,
    timestamp,
    nonce,
    await hashRequestBody(""),
    { query: canonicalizeQuery(new URL(request.url).search) }
  );
  if (!config) {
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

  const configured = (name: string) => Boolean(process.env[name]?.trim());
  const topics = {
    report_ready: configured("WECHAT_TEMPLATE_ID") || configured("MP_SKIN_TEMPLATE_REPORT_READY"),
    lifecycle_day1:
      configured("WECHAT_TEMPLATE_ID_LIFECYCLE_DAY1") ||
      configured("MP_SKIN_TEMPLATE_LIFECYCLE_DAY1"),
    lifecycle_day3:
      configured("WECHAT_TEMPLATE_ID_LIFECYCLE_DAY3") ||
      configured("MP_SKIN_TEMPLATE_LIFECYCLE_DAY3"),
    lifecycle_day7:
      configured("WECHAT_TEMPLATE_ID_LIFECYCLE_DAY7") ||
      configured("MP_SKIN_TEMPLATE_LIFECYCLE_DAY7"),
    season_change:
      configured("WECHAT_TEMPLATE_ID_SEASON_CHANGE") ||
      configured("MP_SKIN_TEMPLATE_SEASON_CHANGE"),
    retest:
      configured("WECHAT_TEMPLATE_ID_RETEST_REMINDER") ||
      configured("MP_SKIN_TEMPLATE_RETEST_REMINDER"),
  };

  return NextResponse.json(
    { success: true, data: { topics } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
