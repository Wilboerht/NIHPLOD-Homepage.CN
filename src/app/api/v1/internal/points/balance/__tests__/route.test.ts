/**
 * GET /api/v1/internal/points/balance 路由测试（商城查询积分余额与兑礼率）
 * 覆盖：缺鉴权头 401、签名错误 401、参数校验 400、用户不存在 404、
 *      成功返回余额/冻结/解冻时间/兑礼率/等级
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { txClient } = vi.hoisted(() => ({
  txClient: {
    pointLedger: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    pointBalance: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    tokenBlacklist: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
  },
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn(),
  getClientIP: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import {
  canonicalizeQuery,
  generateInternalApiSignature,
  hashRequestBody,
} from "@/lib/internal-api";
import { GET } from "@/app/api/v1/internal/points/balance/route";

const mockRateLimit = rateLimit as ReturnType<typeof vi.fn>;
const mockUserFindUnique = (prisma.user as unknown as { findUnique: ReturnType<typeof vi.fn> })
  .findUnique;

const PATH = "/api/v1/internal/points/balance";
const KEY = "mall-key";
const SECRET = "mall-secret-0123456789abcdef0123456789";

let nonceCounter = 0;

function createSignedRequest(
  params: Record<string, string>,
  options?: { badSignature?: boolean }
): NextRequest {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = `test-nonce-${++nonceCounter}`;
  const bodyHash = hashRequestBody("");
  const query = canonicalizeQuery(new URLSearchParams(params).toString());
  let signature = generateInternalApiSignature(
    SECRET,
    "GET",
    PATH,
    timestamp,
    nonce,
    bodyHash,
    query
  );
  if (options?.badSignature) {
    signature = signature.replace(/.$/, signature.endsWith("0") ? "1" : "0");
  }

  return new NextRequest(
    new URL(`${PATH}?${new URLSearchParams(params).toString()}`, "http://localhost:3000"),
    {
      method: "GET",
      headers: {
        "x-internal-api-key": KEY,
        "x-internal-api-signature": signature,
        "x-internal-api-timestamp": String(timestamp),
        "x-internal-api-nonce": nonce,
      },
    } as never
  );
}

describe("GET /api/v1/internal/points/balance（商城查询积分）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INTERNAL_API_KEYS = JSON.stringify([{ project: "mall", key: KEY, secret: SECRET }]);
    mockRateLimit.mockResolvedValue({ success: true });
    (getClientIP as ReturnType<typeof vi.fn>).mockReturnValue("127.0.0.1");
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      membershipLevel: "GOLD",
      totalSpent: 6000,
    });
    txClient.pointLedger.findMany.mockResolvedValue([]);
    txClient.pointLedger.findFirst.mockResolvedValue(null);
    txClient.pointBalance.findUnique.mockResolvedValue({ available: 800, frozen: 0 });
  });

  it("缺少鉴权头应返回 401 MISSING_AUTH", async () => {
    const req = new NextRequest(new URL(`${PATH}?phone=13800138000`, "http://localhost:3000"), {
      method: "GET",
    } as never);

    const res = await GET(req);

    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("MISSING_AUTH");
  });

  it("签名错误应返回 401 UNAUTHORIZED", async () => {
    const res = await GET(createSignedRequest({ phone: "13800138000" }, { badSignature: true }));

    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHORIZED");
  });

  it("手机号格式非法应返回 400 INVALID_PARAMS", async () => {
    const res = await GET(createSignedRequest({ phone: "12345" }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("INVALID_PARAMS");
  });

  it("用户不存在应返回 404 USER_NOT_FOUND", async () => {
    mockUserFindUnique.mockResolvedValue(null);

    const res = await GET(createSignedRequest({ phone: "13800138000" }));

    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("USER_NOT_FOUND");
  });

  it("已注销账户应返回 403 ACCOUNT_DELETED，不泄露余额", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "user-1",
      membershipLevel: "GOLD",
      status: "DELETED",
    });

    const res = await GET(createSignedRequest({ phone: "13800138000" }));

    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("ACCOUNT_DELETED");
  });

  it("成功返回余额与兑礼率（userId 回传；frozen/nextReleaseAt 为废弃兼容字段）", async () => {
    const res = await GET(createSignedRequest({ phone: "13800138000" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.data).toEqual({
      userId: "user-1",
      available: 800,
      frozen: 0,
      // 无冻结期：积分发放即到账，无待解冻积分
      nextReleaseAt: null,
      redeemRate: 1.3,
      membershipLevel: "GOLD",
      totalSpent: 6000,
    });
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { phone: "13800138000" },
      select: { id: true, membershipLevel: true, totalSpent: true, status: true },
    });
  });

  it("userId 定位成功（微信占位号/换绑后账号场景）", async () => {
    const res = await GET(createSignedRequest({ userId: "user-1" }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.data.userId).toBe("user-1");
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { id: "user-1" },
      select: { id: true, membershipLevel: true, totalSpent: true, status: true },
    });
  });

  it("userId 与 phone 同时提供或都未提供应返回 400 INVALID_PARAMS", async () => {
    const bothRes = await GET(createSignedRequest({ userId: "user-1", phone: "13800138000" }));
    expect(bothRes.status).toBe(400);
    expect((await bothRes.json()).error.code).toBe("INVALID_PARAMS");

    // 空 query：签名合法后进入参数校验，两者皆缺 → 400
    const emptyRes = await GET(createSignedRequest({}));
    expect(emptyRes.status).toBe(400);
    expect((await emptyRes.json()).error.code).toBe("INVALID_PARAMS");
  });
});
