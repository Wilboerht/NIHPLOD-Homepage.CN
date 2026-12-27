import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  verifyInternalApiSignature,
  canonicalizeQuery,
  isProjectAllowed,
  isTimestampValid,
  checkAndRecordNonce,
  hashRequestBody,
} from "@/lib/internal-api";
import { getNotificationDeliveryStatuses } from "@/lib/notification-outbox";
import { apiConsole } from "@/lib/logger";
import { readInternalApiBody } from "@/lib/request-body";

const bodySchema = z.object({
  deliveryIds: z.array(z.string().min(1)).min(1).max(100),
});

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "default", { maxRequests: 60, windowMs: 60 * 1000 });
    if (!limitResult.success) {
      return NextResponse.json({ success: false, error: { code: "RATE_LIMITED" } }, { status: 429 });
    }

    const key = request.headers.get("x-internal-api-key");
    const signature = request.headers.get("x-internal-api-signature");
    const timestampHeader = request.headers.get("x-internal-api-timestamp");
    const nonce = request.headers.get("x-internal-api-nonce");
    if (!key || !signature || !timestampHeader || !nonce) {
      return NextResponse.json({ success: false, error: { code: "MISSING_AUTH" } }, { status: 401 });
    }
    const timestamp = Number(timestampHeader);
    if (!Number.isInteger(timestamp) || !isTimestampValid(timestamp)) {
      return NextResponse.json({ success: false, error: { code: "INVALID_TIMESTAMP" } }, { status: 401 });
    }

    const bodyText = await readInternalApiBody(request);
    const bodyHash = await hashRequestBody(bodyText);
    const path = "/api/v1/internal/wechat/delivery-status";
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
    if (!config || !isProjectAllowed(config, ["advisor"])) {
      return NextResponse.json({ success: false, error: { code: "UNAUTHORIZED" } }, { status: 401 });
    }
    if (!(await checkAndRecordNonce(nonce))) {
      return NextResponse.json({ success: false, error: { code: "REPLAY_ATTACK" } }, { status: 401 });
    }

    let body: unknown;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return NextResponse.json({ success: false, error: { code: "INVALID_JSON" } }, { status: 400 });
    }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: { code: "INVALID_PARAMS" } }, { status: 400 });
    }
    const deliveries = await getNotificationDeliveryStatuses(parsed.data.deliveryIds);
    return NextResponse.json({ success: true, data: { deliveries } });
  } catch (error) {
    apiConsole.error("[InternalApiV1] delivery-status 异常:", error);
    return NextResponse.json({ success: false, error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  }
}
