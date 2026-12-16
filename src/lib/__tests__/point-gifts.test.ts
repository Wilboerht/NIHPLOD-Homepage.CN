/**
 * 积分兑换核心逻辑测试（兑换产品来自产品库）
 * 覆盖：兑礼率折算（普通档不参与）、兑换事务（幂等/产品校验/事务内等级重读/地址校验/余额预检/库存扣减/扣分/记录/并发唯一约束兜底）、履约 CAS
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { txClient } = vi.hoisted(() => ({
  txClient: {
    pointRedemption: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    pointBalance: { findUnique: vi.fn() },
    pointRedemptionEvent: { create: vi.fn().mockResolvedValue({}) },
    product: { findUnique: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    userAddress: { findUnique: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
    product: { findMany: vi.fn() },
    pointRedemption: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    pointBalance: { findUnique: vi.fn() },
    userAddress: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/points-ledger", () => ({
  redeemPoints: vi.fn(),
  getPointBalanceView: vi.fn(),
  lockPointBalance: vi.fn().mockResolvedValue(undefined),
  adjustPoints: vi.fn().mockResolvedValue({ duplicated: false }),
  POINT_TX_OPTIONS: {},
  withPointTxRetry: async <T>(fn: () => Promise<T>) => fn(),
}));

import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { getPointBalanceView, redeemPoints } from "@/lib/points-ledger";
import { giftCostForUser, redeemGiftForUser, fulfillRedemption } from "@/lib/point-gifts";

const mockRedeemPoints = redeemPoints as ReturnType<typeof vi.fn>;
const mockGetPointBalanceView = getPointBalanceView as ReturnType<typeof vi.fn>;
const mockTxFindUnique = txClient.pointRedemption.findUnique as ReturnType<typeof vi.fn>;
const mockTxCreate = txClient.pointRedemption.create as ReturnType<typeof vi.fn>;
const mockTxBalanceFind = txClient.pointBalance.findUnique as ReturnType<typeof vi.fn>;
const mockTxProductFind = txClient.product.findUnique as ReturnType<typeof vi.fn>;
const mockTxProductUpdateMany = txClient.product.updateMany as ReturnType<typeof vi.fn>;
const mockTxUserFind = txClient.user.findUnique as ReturnType<typeof vi.fn>;
const mockTxAddressFind = txClient.userAddress.findUnique as ReturnType<typeof vi.fn>;
const mockTxRedemptionCount = txClient.pointRedemption.count as ReturnType<typeof vi.fn>;
const mockPrismaRedemptionFind = (
  prisma.pointRedemption as unknown as { findUnique: ReturnType<typeof vi.fn> }
).findUnique;

const REDEEMABLE_PRODUCT = {
  id: "product-1",
  name: "洁面乳",
  price: new Prisma.Decimal("300.00"),
  pointRedeemable: true,
  published: true,
  redeemStock: null,
  redeemLimitPerUser: null,
  redeemLimitWindowDays: null,
};

const SHIPPING_ADDRESS = {
  userId: "user-1",
  recipient: "张三",
  phone: "13800138000",
  region: "上海市 浦东新区",
  detail: "世纪大道 100 号",
};

describe("giftCostForUser 兑礼率折算", () => {
  const price = new Prisma.Decimal("300.00");

  it("普通档不可兑礼（null），银/金/钻按 1 / 1.3 / 1.5 向下取整", () => {
    expect(giftCostForUser(price, "REGULAR")).toBeNull();
    expect(giftCostForUser(price, "SILVER")).toBe(300);
    expect(giftCostForUser(price, "GOLD")).toBe(230); // ⌊300/1.3⌋
    expect(giftCostForUser(price, "DIAMOND")).toBe(200);
  });

  it("价格极低时至少扣 1 分", () => {
    expect(giftCostForUser(new Prisma.Decimal("1.00"), "DIAMOND")).toBe(1);
  });
});

describe("redeemGiftForUser 兑换事务", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTxFindUnique.mockResolvedValue(null);
    mockTxProductFind.mockResolvedValue(REDEEMABLE_PRODUCT);
    mockTxProductUpdateMany.mockResolvedValue({ count: 1 });
    mockTxUserFind.mockResolvedValue({ membershipLevel: "GOLD", status: "ACTIVE" });
    mockTxAddressFind.mockResolvedValue(SHIPPING_ADDRESS);
    mockTxBalanceFind.mockResolvedValue({ available: 770 });
    mockTxCreate.mockResolvedValue({ id: "redemption-1" });
    mockTxRedemptionCount.mockResolvedValue(0);
    mockGetPointBalanceView.mockResolvedValue({ available: 770, frozen: 0, nextReleaseAt: null });
    mockRedeemPoints.mockResolvedValue({ ok: true, available: 770, spent: 230 });
  });

  it("成功兑换：按事务内读取的等级折算扣分并生成兑换记录（含产品/收货快照）", async () => {
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toEqual({
      ok: true,
      duplicated: false,
      points: 230,
      available: 770,
      redemptionId: "redemption-1",
    });
    expect(mockTxAddressFind).toHaveBeenCalledWith({
      where: { id: "addr-1" },
      select: { userId: true, recipient: true, phone: true, region: true, detail: true },
    });
    expect(mockRedeemPoints).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: "user-1",
        amount: 230,
        reference: "redeem:user-1:req-1",
        note: "兑换产品：洁面乳",
      })
    );
    expect(mockTxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        productId: "product-1",
        productName: "洁面乳",
        priceYuan: new Prisma.Decimal("300.00"),
        points: 230,
        reference: "redeem:user-1:req-1",
        recipient: "张三",
        phone: "13800138000",
        address: "上海市 浦东新区 世纪大道 100 号",
      }),
    });
  });

  it("终身限购达到上限时拒绝兑换", async () => {
    mockTxProductFind.mockResolvedValue({
      ...REDEEMABLE_PRODUCT,
      redeemLimitPerUser: 1,
      redeemLimitWindowDays: null,
    });
    mockTxRedemptionCount.mockResolvedValue(1);

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toMatchObject({
      ok: false,
      code: "REDEMPTION_LIMIT_REACHED",
      limit: 1,
      windowDays: null,
      used: 1,
    });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
    expect(mockTxProductUpdateMany).not.toHaveBeenCalled();
  });

  it("滚动限购只统计窗口内 PENDING/FULFILLED 的兑换", async () => {
    mockTxProductFind.mockResolvedValue({
      ...REDEEMABLE_PRODUCT,
      redeemLimitPerUser: 2,
      redeemLimitWindowDays: 30,
    });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result.ok).toBe(true);
    expect(mockTxRedemptionCount).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        productId: "product-1",
        status: { notIn: ["CANCELLED", "REFUNDED"] },
        createdAt: { gte: expect.any(Date) },
      },
    });
  });

  it("同一请求单重复提交：幂等返回，不重复扣分（余额取真实值）", async () => {
    mockTxFindUnique.mockResolvedValue({ id: "redemption-1", points: 230 });
    mockGetPointBalanceView.mockResolvedValue({ available: 500, frozen: 0, nextReleaseAt: null });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toEqual({
      ok: true,
      duplicated: true,
      points: 230,
      available: 500,
      redemptionId: "redemption-1",
    });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
  });

  it("并发同一 requestId：拿到用户锁后重新检查，返回幂等结果而不是 500/409", async () => {
    mockTxFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "redemption-1", points: 230 });
    mockGetPointBalanceView.mockResolvedValue({ available: 460, frozen: 0, nextReleaseAt: null });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toEqual({
      ok: true,
      duplicated: true,
      points: 230,
      available: 460,
      redemptionId: "redemption-1",
    });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
  });

  it("redeemPoints 返回 spent=0（并发已写入流水）时回读兑换单并幂等返回", async () => {
    mockTxFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "redemption-1", points: 230 });
    mockRedeemPoints.mockResolvedValue({ ok: true, available: 540, spent: 0 });
    mockGetPointBalanceView.mockResolvedValue({ available: 540, frozen: 0, nextReleaseAt: null });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toEqual({
      ok: true,
      duplicated: true,
      points: 230,
      available: 540,
      redemptionId: "redemption-1",
    });
  });

  it("产品不存在：PRODUCT_NOT_FOUND", async () => {
    mockTxProductFind.mockResolvedValue(null);
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-x",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: false, code: "PRODUCT_NOT_FOUND" });
  });

  it("产品未标记可兑/未发布：PRODUCT_NOT_REDEEMABLE", async () => {
    mockTxProductFind.mockResolvedValue({ ...REDEEMABLE_PRODUCT, pointRedeemable: false });
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: false, code: "PRODUCT_NOT_REDEEMABLE" });
  });

  it("事务内读到普通档：NOT_ELIGIBLE（等级以事务内重读为准）", async () => {
    mockTxUserFind.mockResolvedValue({ membershipLevel: "REGULAR", status: "ACTIVE" });
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: false, code: "NOT_ELIGIBLE" });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
  });

  it("收货地址不存在或不属于当前用户：ADDRESS_NOT_FOUND 且不扣分", async () => {
    mockTxAddressFind.mockResolvedValue({ ...SHIPPING_ADDRESS, userId: "other-user" });
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: false, code: "ADDRESS_NOT_FOUND" });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it("限量库存：条件扣减（CAS）成功后正常兑换", async () => {
    mockTxProductFind.mockResolvedValue({ ...REDEEMABLE_PRODUCT, redeemStock: 5 });
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: true, duplicated: false });
    expect(mockTxProductUpdateMany).toHaveBeenCalledWith({
      where: { id: "product-1", redeemStock: { gte: 1 } },
      data: { redeemStock: { decrement: 1 } },
    });
  });

  it("库存为 0（条件更新命中 0 行）：OUT_OF_STOCK 且不扣分", async () => {
    mockTxProductFind.mockResolvedValue({ ...REDEEMABLE_PRODUCT, redeemStock: 0 });
    mockTxProductUpdateMany.mockResolvedValue({ count: 0 });
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: false, code: "OUT_OF_STOCK" });
    expect(mockRedeemPoints).not.toHaveBeenCalled();
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it("redeemStock 为 null：不限量，不扣库存", async () => {
    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });
    expect(result).toMatchObject({ ok: true });
    expect(mockTxProductUpdateMany).not.toHaveBeenCalled();
  });

  it("余额不足（扣分前预检）：INSUFFICIENT，不扣库存、不扣分、不生成记录", async () => {
    mockTxProductFind.mockResolvedValue({ ...REDEEMABLE_PRODUCT, redeemStock: 5 });
    mockTxBalanceFind.mockResolvedValue({ available: 10 });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toMatchObject({ ok: false, code: "INSUFFICIENT" });
    expect(mockTxProductUpdateMany).not.toHaveBeenCalled();
    expect(mockRedeemPoints).not.toHaveBeenCalled();
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it("预检通过但扣分 CAS 失败（并发扣光）：INSUFFICIENT 且抛错回滚已扣库存", async () => {
    mockTxProductFind.mockResolvedValue({ ...REDEEMABLE_PRODUCT, redeemStock: 5 });
    mockRedeemPoints.mockResolvedValue({ ok: false, code: "INSUFFICIENT", available: 0 });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toMatchObject({ ok: false, code: "INSUFFICIENT" });
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it("并发同一 requestId 撞唯一约束（P2002）：返回幂等结果而非 500", async () => {
    mockTxCreate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );
    mockPrismaRedemptionFind.mockResolvedValue({ id: "redemption-9", points: 230 });
    mockGetPointBalanceView.mockResolvedValue({ available: 480, frozen: 0, nextReleaseAt: null });

    const result = await redeemGiftForUser({
      userId: "user-1",
      productId: "product-1",
      requestId: "req-1",
      addressId: "addr-1",
    });

    expect(result).toEqual({
      ok: true,
      duplicated: true,
      points: 230,
      available: 480,
      redemptionId: "redemption-9",
    });
  });
});

describe("fulfillRedemption 履约", () => {
  const mockFindUnique = txClient.pointRedemption.findUnique as ReturnType<typeof vi.fn>;
  const mockUpdateMany = txClient.pointRedemption.updateMany as ReturnType<typeof vi.fn>;
  const mockBalanceFind = txClient.pointBalance.findUnique as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    txClient.$queryRaw.mockResolvedValue([{ id: "bal-1" }]);
    mockBalanceFind.mockResolvedValue({ available: 0 });
  });

  it("PENDING → FULFILLED（CAS 抢占成功）", async () => {
    mockFindUnique.mockResolvedValue({
      id: "r1",
      status: "PENDING",
      userId: "user-1",
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      user: { status: "ACTIVE" },
    });
    mockUpdateMany.mockResolvedValue({ count: 1 });

    const result = await fulfillRedemption({ redemptionId: "r1", adminId: "admin-1" });

    expect(result).toEqual({ ok: true });
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "r1", status: "PENDING" },
      data: { status: "FULFILLED", fulfilledAt: expect.any(Date) },
    });
  });

  it("记录不存在：NOT_FOUND", async () => {
    mockFindUnique.mockResolvedValue(null);
    const result = await fulfillRedemption({ redemptionId: "r1", adminId: "admin-1" });
    expect(result).toEqual({ ok: false, code: "NOT_FOUND" });
  });

  it("已处理：ALREADY_PROCESSED", async () => {
    mockFindUnique.mockResolvedValue({ id: "r1", status: "FULFILLED", userId: "user-1" });
    const result = await fulfillRedemption({ redemptionId: "r1", adminId: "admin-1" });
    expect(result).toEqual({ ok: false, code: "ALREADY_PROCESSED" });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("用户积分为负：拒绝履约并要求先人工处置", async () => {
    mockFindUnique.mockResolvedValue({
      id: "r1",
      status: "PENDING",
      userId: "user-1",
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      user: { status: "ACTIVE" },
    });
    mockBalanceFind.mockResolvedValue({ available: -50 });

    const result = await fulfillRedemption({ redemptionId: "r1", adminId: "admin-1" });

    expect(result).toEqual({ ok: false, code: "NEGATIVE_BALANCE", available: -50 });
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("兑换后未满 7 天：保护期内拒绝履约并返回可履约时间", async () => {
    const createdAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    mockFindUnique.mockResolvedValue({
      id: "r1",
      status: "PENDING",
      userId: "user-1",
      createdAt,
      user: { status: "ACTIVE" },
    });

    const result = await fulfillRedemption({ redemptionId: "r1", adminId: "admin-1" });

    expect(result).toEqual({
      ok: false,
      code: "FULFILL_PROTECTION_ACTIVE",
      fulfillableAt: new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    expect(mockUpdateMany).not.toHaveBeenCalled();
    expect(mockBalanceFind).not.toHaveBeenCalled();
  });
});
