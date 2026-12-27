/**
 * 积分商城数据操作核心（用户端）
 *
 * 会话路由（/api/user/points*、/api/user/addresses*）与 OAuth 资源端点
 * （/api/oauth/points*、/api/oauth/addresses*）共用，避免两套入口在
 * 分值折算、幂等、地址默认规则与响应契约上出现分叉。
 * 鉴权与限流由各入口自行处理，这里只接收已鉴权的 userId。
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { validateCUID } from "@/lib/validation";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  isBodyTooLargeError,
  payloadTooLargeResponse,
  readJsonBodyOrDefault,
} from "@/lib/request-body";
import { listRedeemableProducts, giftCostForUser, redeemGiftForUser } from "@/lib/point-gifts";
import { notifyNewRedemption } from "@/lib/admin-notify";
import { getPointBalanceView, POINT_GRANT_LEDGER_TYPES } from "@/lib/points-ledger";
import { normalizeMembershipLevel, POINT_REDEEM_RATES } from "@/lib/membership";
import { MAX_ADDRESSES, addressFieldsSchema, type UserAddressView } from "@/lib/user-address";
import { isOwnedSpentProofImageRef, isValidSpentProofImageRef } from "@/lib/spent-adjustment-meta";
import { htmlToPlainText } from "@/lib/html-sanitize";
import { buildPurchaseJump } from "@/lib/purchase-jump";
import { getRedemptionProtectionView } from "@/lib/redemption-protection";
import { isPurchasePlatformKey } from "@/lib/purchase-platforms";
import { querySfRoutes } from "@/lib/sf-express";
import {
  confirmRedemption,
  getRedemptionTimeline,
  requestAfterSales,
  submitReturnShipment,
} from "@/lib/redemption-state-machine";
import type { MembershipLevel } from "@/generated/prisma/client";
import type { ProductData } from "@/components/website/ProductDrawer";

const REDEMPTION_PAGE_SIZE = 10;
const LEDGER_PAGE_SIZE = 20;
/** 即将过期提醒窗口（天） */
const EXPIRING_WINDOW_DAYS = 30;
/** 积分明细查询窗口：近一年（365 天） */
const LEDGER_WINDOW_DAYS = 365;

const redemptionQuerySchema = z.object({
  offset: z.preprocess(
    (val) => (val === undefined || val === null || val === "" ? 0 : Number(val)),
    z.number().int().min(0).max(10000)
  ),
});

const ledgerQuerySchema = z.object({
  offset: z.preprocess(
    (val) => (val === undefined || val === null || val === "" ? 0 : Number(val)),
    z.number().int().min(0).max(10000)
  ),
});

const redeemSchema = z.object({
  productId: z.string().min(1).max(64),
  addressId: z.string().min(1, "请选择收货地址").max(64),
  requestId: z.string().min(1, "缺少请求标识").max(64),
  // 客户端确认页展示的积分；价格/等级变化时服务端拒绝并要求重新确认
  expectedPoints: z.number().int().min(1).optional(),
});

const afterSalesSchema = z.object({
  requestId: z.string().min(1, "缺少请求标识").max(64),
  reason: z.string().trim().min(1, "请填写售后原因").max(500),
  images: z
    .array(z.string().max(500).refine(isValidSpentProofImageRef, "凭证图片格式不正确"))
    .max(3)
    .optional(),
});

const returnShipmentSchema = z.object({
  waybillNo: z
    .string()
    .trim()
    .min(8, "运单号格式不正确")
    .max(32, "运单号过长")
    .regex(/^[A-Za-z0-9-]+$/, "运单号格式不正确"),
  carrier: z.string().trim().max(20).optional(),
});

function invalidParams(message: string): NextResponse {
  return NextResponse.json(
    { success: false, error: { code: "INVALID_PARAMS", message } },
    { status: 400 }
  );
}

function internalError(message = "服务器错误"): NextResponse {
  return NextResponse.json(
    { success: false, error: { code: "INTERNAL_ERROR", message } },
    { status: 500 }
  );
}

/**
 * 读取有上限的 JSON body。
 * 兑换/售后/地址写接口都直接接收用户请求，必须有请求体大小上限；
 * 非法 JSON 统一按参数错误返回（调用方再用 zod 做字段校验）。
 */
async function readJsonOrInvalid(
  request: Request
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    return {
      ok: true,
      data: await readJsonBodyOrDefault(request, BODY_LIMITS.defaultJson, null),
    };
  } catch (error) {
    if (isBodyTooLargeError(error)) {
      return { ok: false, response: payloadTooLargeResponse(error.limit) };
    }
    return { ok: false, response: invalidParams("请求体不是合法 JSON") };
  }
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

function userVisibleLedgerReference(type: string, reference: string): string {
  const ref = reference ?? "";
  if (type === "ADJUST" && ref.startsWith("admin-adjust:")) return "manual-adjust";
  if (type === "ADJUST" && ref.startsWith("approval:")) return "manual-adjust";
  return ref;
}

function userVisibleLedgerNote(
  type: string,
  reference: string,
  note: string | null
): string | null {
  const ref = reference ?? "";
  if (type === "ADJUST" && ref.startsWith("admin-adjust:")) return "人工调整";
  if (type === "ADJUST" && ref.startsWith("approval:")) return "人工调整";
  if (type === "ADJUST" && ref.startsWith("cancel:")) return "兑换取消退还";
  if (type === "EXPIRE") return "积分过期";
  return note;
}

function toAddressView(a: {
  id: string;
  recipient: string;
  phone: string;
  region: string;
  detail: string;
  isDefault: boolean;
}): UserAddressView {
  return {
    id: a.id,
    recipient: a.recipient,
    phone: a.phone,
    region: a.region,
    detail: a.detail,
    isDefault: a.isDefault,
  };
}

// ============================================
// 积分
// ============================================

/** 积分余额（含物化：过期/释放）与最近 20 条流水 */
export async function getPointsOverviewResponse(userId: string): Promise<NextResponse> {
  try {
    const data = await prisma.$transaction(async (tx) => {
      const balance = await getPointBalanceView(tx, userId);
      const now = new Date();
      const expiringDeadline = new Date(now.getTime() + EXPIRING_WINDOW_DAYS * 24 * 60 * 60 * 1000);

      // 即将过期提醒按全量发放流水统计（不受“最近 20 条”窗口限制），
      // 并以可用余额封顶：负余额/债务场景下真实可损失积分不会超过可用余额。
      const expiringRows = await tx.pointLedger.findMany({
        where: {
          userId,
          type: { in: [...POINT_GRANT_LEDGER_TYPES] },
          remaining: { gt: 0 },
          expiresAt: { gt: now, lte: expiringDeadline },
        },
        orderBy: { expiresAt: "asc" },
        select: { remaining: true, expiresAt: true },
      });
      let earliestExpiry: Date | null = null;
      let earliestBatchTotal = 0;
      for (const row of expiringRows) {
        const remaining = row.remaining ?? 0;
        if (remaining <= 0 || !row.expiresAt) continue;
        if (!earliestExpiry || row.expiresAt < earliestExpiry) {
          earliestExpiry = row.expiresAt;
          earliestBatchTotal = remaining;
        } else if (row.expiresAt.getTime() === earliestExpiry.getTime()) {
          earliestBatchTotal += remaining;
        }
      }
      // 文案是“X 积分将于 DATE 过期”，X 必须是 DATE 当天到期的那一批，
      // 不能把 30 天内其他批次的积分也算进去。
      const usableExpiring = Math.min(earliestBatchTotal, Math.max(0, balance.available));

      const recent = await tx.pointLedger.findMany({
        where: { userId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
        select: {
          id: true,
          type: true,
          amount: true,
          remaining: true,
          note: true,
          reference: true,
          expiresAt: true,
          createdAt: true,
        },
      });
      return {
        ...balance,
        nextReleaseAt: balance.nextReleaseAt?.toISOString() ?? null,
        expiringSoon:
          earliestExpiry && usableExpiring > 0
            ? { points: usableExpiring, date: earliestExpiry.toISOString() }
            : null,
        recent: recent.map((r) => ({
          id: r.id,
          type: r.type,
          amount: r.amount,
          // 剩余未消耗量：用于前端准确计算"即将过期"积分（FIFO 后仍有效的部分）
          remaining: r.remaining,
          note: userVisibleLedgerNote(r.type, r.reference, r.note),
          expiresAt: r.expiresAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });

    return NextResponse.json({ success: true, data }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[UserPoints] 查询失败:", error);
    return internalError();
  }
}

/** 近一年积分流水（offset 分页，每页 20 条；含业务流水号 reference） */
export async function getPointsLedgerResponse(
  userId: string,
  request: Request
): Promise<NextResponse> {
  try {
    const { searchParams } = new URL(request.url);
    const parsed = ledgerQuerySchema.safeParse({ offset: searchParams.get("offset") });
    if (!parsed.success) {
      return invalidParams("参数错误");
    }
    const offset = parsed.data.offset;

    const since = new Date(Date.now() - LEDGER_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const where = { userId, createdAt: { gte: since } };

    const [rows, total] = await Promise.all([
      prisma.pointLedger.findMany({
        where,
        // id 次级排序：同一毫秒写入的多条流水在 offset 分页下顺序稳定
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: offset,
        take: LEDGER_PAGE_SIZE + 1,
        select: {
          id: true,
          type: true,
          amount: true,
          remaining: true,
          note: true,
          reference: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
      prisma.pointLedger.count({ where }),
    ]);

    const hasMore = rows.length > LEDGER_PAGE_SIZE;
    const items = rows.slice(0, LEDGER_PAGE_SIZE).map((r) => ({
      id: r.id,
      type: r.type,
      amount: r.amount,
      remaining: r.remaining,
      note: userVisibleLedgerNote(r.type, r.reference, r.note),
      // 业务流水号（商城单据号 / 幂等键），供用户核对
      reference: userVisibleLedgerReference(r.type, r.reference),
      expiresAt: r.expiresAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));

    return NextResponse.json(
      { success: true, data: { items, hasMore, total } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[UserPointsLedger] 查询失败:", error);
    return internalError();
  }
}

/**
 * 可兑换礼品列表（含按当前等级折算所需积分与产品详情）
 *
 * @param options.plainText 将描述/成分/使用方法由富文本 HTML 转为纯文本
 *   （供纯文本消费方使用，如微信小程序；官网商城不传，保持 HTML 由前端富文本渲染）
 */
export async function getPointGiftsResponse(
  userId: string,
  options: { plainText?: boolean; canonicalPurchaseLinksOnly?: boolean } = {}
): Promise<NextResponse> {
  try {
    const data = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { membershipLevel: true },
      });
      const level: MembershipLevel = normalizeMembershipLevel(user?.membershipLevel) ?? "REGULAR";

      const [products, balance] = await Promise.all([
        listRedeemableProducts(),
        getPointBalanceView(tx, userId),
      ]);

      // 富文本字段的纯文本化（仅转换长文本；名称/规格等保持原样）
      const toText = (value: string | null): string | null =>
        options.plainText && value ? htmlToPlainText(value) : value;

      return {
        membershipLevel: level,
        redeemRate: POINT_REDEEM_RATES[level],
        available: balance.available,
        frozen: balance.frozen,
        gifts: products.map((p) => {
          const cost = giftCostForUser(p.price, level);
          const priceYuan = Number(p.price);
          const detail: ProductData = {
            id: p.id,
            name: p.name,
            nameEn: p.nameEn,
            slug: p.slug,
            description: toText(p.description) ?? "",
            price: priceYuan,
            capacity: p.capacity ?? undefined,
            origin: p.origin || "法国",
            purchaseLinks: p.purchaseLinks
              .filter(
                (l) => !options.canonicalPurchaseLinksOnly || isPurchasePlatformKey(l.platformKey)
              )
              .map((l) => ({
                id: l.id,
                platform: l.platform,
                platformKey: l.platformKey,
                url: l.url,
                miniProgramShortLink: l.miniProgramShortLink ?? undefined,
                miniProgramPath: l.miniProgramPath ?? undefined,
                jump: buildPurchaseJump({
                  platformKey: l.platformKey,
                  miniProgramShortLink: l.miniProgramShortLink,
                  miniProgramPath: l.miniProgramPath,
                }),
              })),
            images: p.images.map((img) => ({ url: img.url, alt: img.alt ?? undefined })),
            category: { name: p.category.name },
            ingredients: toText(p.ingredients) ?? undefined,
            usage: toText(p.usage) ?? undefined,
            benefits: p.benefits,
          };
          return {
            id: p.id,
            name: p.name,
            description: toText(p.description),
            image: p.images[0]?.url ?? null,
            priceYuan,
            cost, // 实际所需积分（普通档为 null）
            affordable: cost !== null && cost <= balance.available,
            // null = 不限量；0 = 已兑完（前端需禁用兑换并展示）
            stock: p.redeemStock,
            detail,
          };
        }),
      };
    });

    return NextResponse.json({ success: true, data }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[UserPointGifts] 查询失败:", error);
    return internalError();
  }
}

/** 兑换礼品（requestId 幂等；地址快照入库） */
export async function redeemPointsResponse(
  userId: string,
  request: Request,
  options: { clientId?: string | null } = {}
): Promise<NextResponse> {
  try {
    const bodyResult = await readJsonOrInvalid(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = redeemSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return invalidParams(parsed.error.issues[0]?.message || "参数错误");
    }

    const { productId, addressId, requestId, expectedPoints } = parsed.data;
    if (!validateCUID(productId) || !validateCUID(addressId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ID", message: "非法 ID 格式" } },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { membershipLevel: true },
    });
    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "USER_NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    const result = await redeemGiftForUser({
      userId,
      productId,
      addressId,
      requestId,
      expectedPoints,
      clientId: options.clientId ?? null,
    });

    if (!result.ok) {
      const statusMap: Record<string, number> = {
        PRODUCT_NOT_FOUND: 404,
        PRODUCT_NOT_REDEEMABLE: 400,
        NOT_ELIGIBLE: 403,
        ADDRESS_NOT_FOUND: 400,
        OUT_OF_STOCK: 400,
        INSUFFICIENT: 400,
        REFERENCE_CONFLICT: 409,
        INVALID_REQUEST: 400,
        PRICE_CHANGED: 409,
        REDEMPTION_LIMIT_REACHED: 409,
        ACCOUNT_DISABLED: 403,
      };
      return NextResponse.json(
        {
          success: false,
          error: { code: result.code, message: result.message },
          ...(result.currentPoints !== undefined ? { data: { points: result.currentPoints } } : {}),
          ...(result.code === "REDEMPTION_LIMIT_REACHED"
            ? {
                data: {
                  limit: result.limit,
                  windowDays: result.windowDays,
                  used: result.used,
                  remaining: result.remaining,
                },
              }
            : {}),
        },
        { status: statusMap[result.code] ?? 500 }
      );
    }

    // 管理端企业微信群通知（幂等重放不重复发送；响应返回后异步发送）
    if (!result.duplicated) {
      notifyNewRedemption(result.redemptionId);
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          redemptionId: result.redemptionId,
          points: result.points,
          available: result.available,
          duplicated: result.duplicated,
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[UserPointRedeem] 兑换失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "兑换失败，请稍后重试" } },
      { status: 500 }
    );
  }
}

/** 我的兑换记录（offset 分页，多取 1 条判断 hasMore） */
export async function getRedemptionsResponse(
  userId: string,
  request: Request
): Promise<NextResponse> {
  try {
    const { searchParams } = new URL(request.url);
    const parsed = redemptionQuerySchema.safeParse({ offset: searchParams.get("offset") });
    if (!parsed.success) {
      return invalidParams("参数错误");
    }

    const offset = parsed.data.offset;

    const [rows, total] = await Promise.all([
      prisma.pointRedemption.findMany({
        where: { userId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: offset,
        take: REDEMPTION_PAGE_SIZE + 1,
        select: {
          id: true,
          productId: true,
          productName: true,
          priceYuan: true,
          points: true,
          status: true,
          recipient: true,
          phone: true,
          address: true,
          carrier: true,
          waybillNo: true,
          fulfilledAt: true,
          completedAt: true,
          cancelledAt: true,
          cancelNote: true,
          afterSalesRequestedAt: true,
          afterSalesReason: true,
          afterSalesImages: true,
          afterSalesReviewNote: true,
          afterSalesApprovedAt: true,
          afterSalesClosedAt: true,
          returnWaybillNo: true,
          returnCarrier: true,
          returnShippedAt: true,
          returnReceivedAt: true,
          refundedPoints: true,
          refundedAt: true,
          createdAt: true,
          product: {
            select: {
              images: {
                orderBy: { order: "asc" },
                take: 1,
                select: { url: true },
              },
            },
          },
        },
      }),
      prisma.pointRedemption.count({ where: { userId } }),
    ]);

    const hasMore = rows.length > REDEMPTION_PAGE_SIZE;
    const redemptions = rows.slice(0, REDEMPTION_PAGE_SIZE).map((r) => ({
      id: r.id,
      productId: r.productId,
      productName: r.productName,
      image: r.product?.images[0]?.url ?? null,
      priceYuan: Number(r.priceYuan),
      points: r.points,
      status: r.status,
      recipient: r.recipient,
      phone: r.phone,
      address: r.address,
      carrier: r.carrier,
      waybillNo: r.waybillNo,
      fulfilledAt: r.fulfilledAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
      cancelledAt: r.cancelledAt?.toISOString() ?? null,
      cancelNote: r.cancelNote,
      afterSalesRequestedAt: r.afterSalesRequestedAt?.toISOString() ?? null,
      afterSalesReason: r.afterSalesReason,
      afterSalesImages: r.afterSalesImages,
      afterSalesReviewNote: r.afterSalesReviewNote,
      afterSalesApprovedAt: r.afterSalesApprovedAt?.toISOString() ?? null,
      afterSalesClosedAt: r.afterSalesClosedAt?.toISOString() ?? null,
      returnWaybillNo: r.returnWaybillNo,
      returnCarrier: r.returnCarrier,
      returnShippedAt: r.returnShippedAt?.toISOString() ?? null,
      returnReceivedAt: r.returnReceivedAt?.toISOString() ?? null,
      refundedPoints: r.refundedPoints,
      refundedAt: r.refundedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      ...getRedemptionProtectionView(r.createdAt),
    }));

    return NextResponse.json(
      {
        success: true,
        data: { redemptions, hasMore, total },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[UserPointRedemptions] 查询失败:", error);
    return internalError();
  }
}

/** 兑换物流轨迹（仅本人；未录入运单号 400 NO_WAYBILL；丰桥未配置 supported=false） */
export async function getRedemptionTrackingResponse(
  userId: string,
  redemptionId: string
): Promise<NextResponse> {
  try {
    if (!validateCUID(redemptionId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ID", message: "非法 ID 格式" } },
        { status: 400 }
      );
    }

    const redemption = await prisma.pointRedemption.findUnique({
      where: { id: redemptionId },
      select: { userId: true, carrier: true, waybillNo: true },
    });
    if (!redemption || redemption.userId !== userId) {
      // 越权查询统一 404，不泄露记录存在性
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "兑换记录不存在" } },
        { status: 404 }
      );
    }

    if (!redemption.waybillNo) {
      return NextResponse.json(
        { success: false, error: { code: "NO_WAYBILL", message: "暂无运单号" } },
        { status: 400 }
      );
    }

    const result = await querySfRoutes(redemption.waybillNo);

    if (!result.ok) {
      if (result.reason === "NOT_CONFIGURED") {
        return NextResponse.json({
          success: true,
          data: {
            waybillNo: redemption.waybillNo,
            carrier: redemption.carrier,
            supported: false,
            routes: null,
            error: null,
          },
        });
      }
      return NextResponse.json({
        success: true,
        data: {
          waybillNo: redemption.waybillNo,
          carrier: redemption.carrier,
          supported: true,
          routes: null,
          error: result.message ?? "轨迹查询失败",
        },
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        waybillNo: redemption.waybillNo,
        carrier: redemption.carrier,
        supported: true,
        routes: result.routes,
        error: null,
      },
    });
  } catch (error) {
    apiConsole.error("[UserPointTracking] 轨迹查询失败:", error);
    return internalError();
  }
}

export async function confirmRedemptionResponse(
  userId: string,
  redemptionId: string
): Promise<NextResponse> {
  if (!validateCUID(redemptionId)) return invalidParams("非法 ID 格式");
  const result = await confirmRedemption({ redemptionId, userId });
  if (!result.ok) {
    const status = result.code === "NOT_FOUND" ? 404 : result.code === "INTERNAL_ERROR" ? 500 : 409;
    return NextResponse.json(
      { success: false, error: { code: result.code, message: result.message } },
      { status }
    );
  }
  return NextResponse.json({ success: true, data: { status: result.status } });
}

export async function requestAfterSalesResponse(
  userId: string,
  redemptionId: string,
  request: Request
): Promise<NextResponse> {
  if (!validateCUID(redemptionId)) return invalidParams("非法 ID 格式");
  const bodyResult = await readJsonOrInvalid(request);
  if (!bodyResult.ok) return bodyResult.response;
  const parsed = afterSalesSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return invalidParams(parsed.error.issues[0]?.message || "参数错误");
  }
  if (parsed.data.images?.some((image) => !isOwnedSpentProofImageRef(image, userId))) {
    return invalidParams("凭证图片不属于当前用户");
  }
  const result = await requestAfterSales({
    redemptionId,
    userId,
    requestId: parsed.data.requestId,
    reason: parsed.data.reason,
    images: parsed.data.images,
  });
  if (!result.ok) {
    const status = result.code === "NOT_FOUND" ? 404 : result.code === "INTERNAL_ERROR" ? 500 : 409;
    return NextResponse.json(
      { success: false, error: { code: result.code, message: result.message } },
      { status }
    );
  }
  return NextResponse.json({ success: true, data: { status: result.status } });
}

export async function submitReturnShipmentResponse(
  userId: string,
  redemptionId: string,
  request: Request
): Promise<NextResponse> {
  if (!validateCUID(redemptionId)) return invalidParams("非法 ID 格式");
  const bodyResult = await readJsonOrInvalid(request);
  if (!bodyResult.ok) return bodyResult.response;
  const parsed = returnShipmentSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return invalidParams(parsed.error.issues[0]?.message || "参数错误");
  }
  const result = await submitReturnShipment({
    redemptionId,
    userId,
    waybillNo: parsed.data.waybillNo,
    carrier: parsed.data.carrier,
  });
  if (!result.ok) {
    const status = result.code === "NOT_FOUND" ? 404 : result.code === "INTERNAL_ERROR" ? 500 : 409;
    return NextResponse.json(
      { success: false, error: { code: result.code, message: result.message } },
      { status }
    );
  }
  return NextResponse.json({ success: true, data: { status: result.status } });
}

export async function getRedemptionDetailResponse(
  userId: string,
  redemptionId: string
): Promise<NextResponse> {
  if (!validateCUID(redemptionId)) return invalidParams("非法 ID 格式");
  const detail = await getRedemptionTimeline(redemptionId, userId);
  if (!detail) {
    return NextResponse.json(
      { success: false, error: { code: "NOT_FOUND", message: "兑换记录不存在" } },
      { status: 404 }
    );
  }
  const { product, ...detailData } = detail;
  return NextResponse.json(
    {
      success: true,
      data: {
        ...detailData,
        image: product?.images[0]?.url ?? null,
        priceYuan: Number(detail.priceYuan),
        createdAt: detail.createdAt.toISOString(),
        fulfilledAt: detail.fulfilledAt?.toISOString() ?? null,
        completedAt: detail.completedAt?.toISOString() ?? null,
        cancelledAt: detail.cancelledAt?.toISOString() ?? null,
        afterSalesRequestedAt: detail.afterSalesRequestedAt?.toISOString() ?? null,
        afterSalesReviewedAt: detail.afterSalesReviewedAt?.toISOString() ?? null,
        afterSalesApprovedAt: detail.afterSalesApprovedAt?.toISOString() ?? null,
        afterSalesClosedAt: detail.afterSalesClosedAt?.toISOString() ?? null,
        returnShippedAt: detail.returnShippedAt?.toISOString() ?? null,
        returnReceivedAt: detail.returnReceivedAt?.toISOString() ?? null,
        refundedAt: detail.refundedAt?.toISOString() ?? null,
        events: detail.events.map((event) => ({
          ...event,
          createdAt: event.createdAt.toISOString(),
        })),
      },
    },
    { headers: NO_STORE_HEADERS }
  );
}

// ============================================
// 收货地址簿
// ============================================

export async function getAddressesResponse(userId: string): Promise<NextResponse> {
  try {
    const addresses = await prisma.userAddress.findMany({
      where: { userId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
    });
    return NextResponse.json({
      success: true,
      data: { addresses: addresses.map(toAddressView) },
    });
  } catch (error) {
    apiConsole.error("[UserAddress] 查询失败:", error);
    return internalError();
  }
}

/** 新增地址（第一条自动默认；isDefault=true 取消其他默认；上限 MAX_ADDRESSES） */
export async function createAddressResponse(
  userId: string,
  request: Request
): Promise<NextResponse> {
  try {
    const bodyResult = await readJsonOrInvalid(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = addressFieldsSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return invalidParams(parsed.error.issues[0]?.message || "参数错误");
    }

    const { recipient, phone, region, detail, isDefault } = parsed.data;

    const result = await prisma.$transaction(async (tx) => {
      // 锁定用户行：序列化同用户的地址写入，消除"上限计数"与"默认地址切换"的竞态
      // （并发下曾可超出 MAX_ADDRESSES 或产生多条默认地址）
      const lockedUsers = await tx.$queryRaw<
        { status: string }[]
      >`SELECT status FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if (lockedUsers[0]?.status !== "ACTIVE") return { kind: "disabled" as const };

      const count = await tx.userAddress.count({ where: { userId } });
      if (count >= MAX_ADDRESSES) {
        return { kind: "limit" as const };
      }

      const makeDefault = isDefault === true || count === 0;
      if (makeDefault) {
        await tx.userAddress.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }
      const created = await tx.userAddress.create({
        data: { userId, recipient, phone, region, detail, isDefault: makeDefault },
      });
      return { kind: "ok" as const, address: created };
    });

    if (result.kind === "limit" || result.kind === "disabled") {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: result.kind === "limit" ? "ADDRESS_LIMIT" : "ACCOUNT_DISABLED",
            message:
              result.kind === "limit" ? `最多保存 ${MAX_ADDRESSES} 个收货地址` : "账户不可用",
          },
        },
        { status: result.kind === "limit" ? 400 : 403 }
      );
    }

    return NextResponse.json({ success: true, data: { address: toAddressView(result.address) } });
  } catch (error) {
    apiConsole.error("[UserAddress] 新增失败:", error);
    return internalError();
  }
}

/** 编辑地址（越权 404；原默认被显式取消时自动顺延一条默认） */
export async function updateAddressResponse(
  userId: string,
  id: string,
  request: Request
): Promise<NextResponse> {
  try {
    if (!validateCUID(id)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ID", message: "非法 ID 格式" } },
        { status: 400 }
      );
    }

    const bodyResult = await readJsonOrInvalid(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = addressFieldsSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return invalidParams(parsed.error.issues[0]?.message || "参数错误");
    }

    const { recipient, phone, region, detail, isDefault } = parsed.data;

    const address = await prisma.$transaction(async (tx) => {
      // 锁定用户行：与新增/删除互斥，保证"单一默认地址"不变量
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;

      // 锁内重新读取当前状态：事务外读取的 isDefault 可能已被并发请求改变，
      // 基于陈旧值做"顺延默认"会与部分唯一索引冲突（500）
      const current = await tx.userAddress.findUnique({
        where: { id },
        select: { userId: true, isDefault: true },
      });
      if (!current || current.userId !== userId) {
        // 越权/已被并发删除：统一 404，不泄露存在性
        return null;
      }

      if (isDefault === true) {
        await tx.userAddress.updateMany({
          where: { userId, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.userAddress.update({
        where: { id },
        data: {
          recipient,
          phone,
          region,
          detail,
          // 未显式传 isDefault 时保留原值；显式 false 表示取消默认
          isDefault: isDefault === undefined ? undefined : isDefault,
        },
      });
      if (current.isDefault && isDefault === false) {
        const earliest = await tx.userAddress.findFirst({
          where: { userId, id: { not: id } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        if (earliest) {
          await tx.userAddress.update({ where: { id: earliest.id }, data: { isDefault: true } });
        }
      }
      return updated;
    });

    if (!address) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "收货地址不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: { address: toAddressView(address) } });
  } catch (error) {
    apiConsole.error("[UserAddress] 编辑失败:", error);
    return internalError();
  }
}

/** 删除地址（越权 404；删除默认地址后自动顺延一条默认） */
export async function deleteAddressResponse(userId: string, id: string): Promise<NextResponse> {
  try {
    if (!validateCUID(id)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ID", message: "非法 ID 格式" } },
        { status: 400 }
      );
    }

    const deleted = await prisma.$transaction(async (tx) => {
      // 锁定用户行：与新增/编辑互斥，保证"单一默认地址"不变量
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;

      // 锁内重新读取：避免用陈旧 isDefault 做"顺延默认"而撞部分唯一索引
      const current = await tx.userAddress.findUnique({
        where: { id },
        select: { userId: true, isDefault: true },
      });
      if (!current || current.userId !== userId) {
        return false;
      }

      await tx.userAddress.delete({ where: { id } });
      if (current.isDefault) {
        const earliest = await tx.userAddress.findFirst({
          where: { userId },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        if (earliest) {
          await tx.userAddress.update({ where: { id: earliest.id }, data: { isDefault: true } });
        }
      }
      return true;
    });

    if (!deleted) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "收货地址不存在" } },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, data: {} });
  } catch (error) {
    apiConsole.error("[UserAddress] 删除失败:", error);
    return internalError();
  }
}
