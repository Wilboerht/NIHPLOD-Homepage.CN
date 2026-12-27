/**
 * 内部 API v1：商城查询用户积分余额与兑礼率
 * GET /api/v1/internal/points/balance?userId=xxx（推荐）或 ?phone=13800138000（兼容）
 *
 * 商城账户页/兑换页展示与折算前调用：官网 SSO 是积分权威账本。
 * 认证方式：HMAC-SHA256 签名（与 /api/v1/internal/points/sync 一致）。
 *
 * 响应：
 *   success: true
 *   data: {
 *     userId: string           // 官网用户 ID
 *     available: number        // 可用积分（可为负：退款超兑债务）
 *     frozen: number           // 恒为 0（无冻结期，字段保留兼容）
 *     nextReleaseAt: string|null // 恒为 null（无冻结期，字段保留兼容）
 *     redeemRate: number|null  // 当前等级兑礼率（null=普通档不可兑礼）
 *     membershipLevel: string  // 当前等级
 *   }
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  verifyInternalApiSignature,
  canonicalizeQuery,
  isProjectAllowed,
  isTimestampValid,
  checkAndRecordNonce,
  hashRequestBody,
} from "@/lib/internal-api";
import { getPointBalanceView } from "@/lib/points-ledger";
import { normalizeMembershipLevel, POINT_REDEEM_RATES } from "@/lib/membership";
import { z } from "zod";
import { apiConsole } from "@/lib/logger";

// 本端点允许的 project 白名单：余额/兑礼率查询对商城与测肤子站开放（只读查询）
const ALLOWED_PROJECTS = ["mall", "advisor"] as const;

const querySchema = z
  .object({
    // 定位用户：userId（推荐）与 phone（兼容）二选一
    userId: z.string().min(1, "userId 不能为空").max(64).optional(),
    phone: z
      .string()
      .regex(/^1[3-9]\d{9}$/, "请输入正确的手机号")
      .optional(),
  })
  .refine((data) => (data.userId ? !data.phone : !!data.phone), {
    message: "userId 与 phone 必须且只能提供一个",
  });

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    // 1. IP 速率限制
    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "default", { maxRequests: 300, windowMs: 60 * 1000 });
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁" } },
        { status: 429 }
      );
    }

    // 2. 读取并校验鉴权头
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

    // 3. 解析 query 并校验签名（nonce 在验签通过后才消费，避免签名错误的请求烧掉 nonce）
    const { searchParams } = new URL(request.url);
    const parsed = querySchema.safeParse({
      userId: searchParams.get("userId") ?? undefined,
      phone: searchParams.get("phone") ?? undefined,
    });
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数错误" } },
        { status: 400 }
      );
    }

    const path = "/api/v1/internal/points/balance";
    // GET 无请求体：bodyHash 为空串的 SHA-256
    const config = verifyInternalApiSignature(
      key,
      signature,
      "GET",
      path,
      timestamp,
      nonce,
      hashRequestBody(""),
      { query: canonicalizeQuery(new URL(request.url).search) }
    );
    if (!config) {
      apiConsole.warn(`[InternalApiV1] points/balance 签名验证失败，key: ${key}, ip: ${ip}`);
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "签名验证失败" } },
        { status: 401 }
      );
    }

    if (!isProjectAllowed(config, ALLOWED_PROJECTS)) {
      apiConsole.warn(
        `[InternalApiV1] project ${config.project} 无权访问 ${path}，key: ${key}, ip: ${ip}`
      );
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

    // 4. 定位用户：userId 优先（稳定，支持微信占位号/换绑后账号），phone 兼容回退
    const user = await prisma.user.findUnique({
      where: parsed.data.userId ? { id: parsed.data.userId } : { phone: parsed.data.phone ?? "" },
      select: { id: true, membershipLevel: true, totalSpent: true, status: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "USER_NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }
    if (user.status === "DELETED") {
      return NextResponse.json(
        { success: false, error: { code: "ACCOUNT_DELETED", message: "账户已注销" } },
        { status: 403 }
      );
    }

    // 5. 查询余额（含物化：过期/释放）
    const balance = await prisma.$transaction((tx) => getPointBalanceView(tx, user.id));

    return NextResponse.json({
      success: true,
      data: {
        userId: user.id,
        available: balance.available,
        frozen: balance.frozen,
        nextReleaseAt: balance.nextReleaseAt?.toISOString() ?? null,
        redeemRate:
          POINT_REDEEM_RATES[normalizeMembershipLevel(user.membershipLevel) ?? "REGULAR"],
        membershipLevel: normalizeMembershipLevel(user.membershipLevel) ?? "REGULAR",
        totalSpent: user.totalSpent,
      },
    });
  } catch (error) {
    apiConsole.error("[InternalApiV1] points/balance 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } },
      { status: 500 }
    );
  }
}
