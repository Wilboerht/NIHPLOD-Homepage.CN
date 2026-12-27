"use client";

/**
 * 积分商城面板（共享）
 * 独立一级 tab「积分商城」：积分余额概览 + 兑换好礼 + 我的兑换记录。
 *
 * 与其它用户面板保持一致外壳（标题栏 + 滚动内容区，stone 中性配色）。
 * 礼品来自产品库 pointRedeemable 标记，按当前等级兑礼率折算扣分；
 * 普通档仅累积积分、不开放兑换（redeemRate=null 时展示解锁提示）。
 * 兑换幂等：requestId 由客户端生成；履约由管理端发货。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Gift,
  ImagePlus,
  Loader2,
  Lock,
  MapPin,
  Plus,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import dynamic from "next/dynamic";
import { AnimatePresence, m } from "framer-motion";
import { useToast } from "@/components/ui/Toast";
import type { ProductData } from "@/components/website/ProductDrawer";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { createClientRequestId } from "@/lib/request-id";
import { fetchWithAuth } from "@/lib/fetch-with-auth";
import { deferInEffect } from "@/hooks/deferInEffect";
import { REDEMPTION_STATUS_LABELS } from "@/lib/redemption-meta";
import { receiptImageSrc } from "@/lib/spent-adjustment-meta";
import { PanelShell } from "../PanelShell";

// 产品详情抽屉体积较大（图片轮播/富文本/购买链接），仅在用户点击礼品时按需加载
const ProductDrawer = dynamic(
  () => import("@/components/website/ProductDrawer").then((m) => m.ProductDrawer),
  { ssr: false }
);

interface GiftItem {
  id: string;
  name: string;
  description: string | null;
  image: string | null;
  priceYuan: number;
  cost: number | null; // 当前等级所需积分（普通档 null）
  affordable: boolean;
  stock: number | null; // null = 不限量；0 = 已兑完
  detail: ProductData; // 详情抽屉数据
}

type RedemptionStatus =
  | "PENDING"
  | "FULFILLED"
  | "COMPLETED"
  | "AFTER_SALES_REQUESTED"
  | "AFTER_SALES_APPROVED"
  | "AFTER_SALES_REJECTED"
  | "RETURNING"
  | "RETURNED"
  | "REFUNDED"
  | "AFTER_SALES_CLOSED"
  | "CANCELLED";

interface RedemptionRecord {
  id: string;
  productName: string;
  priceYuan: number;
  points: number;
  status: RedemptionStatus;
  recipient: string | null;
  phone: string | null;
  address: string | null;
  carrier: string | null;
  waybillNo: string | null;
  fulfilledAt: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  cancelNote?: string | null;
  afterSalesRequestedAt?: string | null;
  afterSalesReason?: string | null;
  afterSalesReviewNote?: string | null;
  afterSalesImages?: string[];
  afterSalesApprovedAt?: string | null;
  afterSalesClosedAt?: string | null;
  returnWaybillNo?: string | null;
  returnCarrier?: string | null;
  returnShippedAt?: string | null;
  returnReceivedAt?: string | null;
  refundedPoints?: number;
  refundedAt?: string | null;
  createdAt: string;
  protectionDays?: number;
  fulfillableAt?: string;
  protectionActive?: boolean;
}

interface TrackingData {
  waybillNo: string;
  carrier: string | null;
  supported: boolean;
  routes: { time: string; description: string; location?: string }[] | null;
  error: string | null;
}

interface GiftsData {
  membershipLevel: string;
  redeemRate: number | null;
  available: number;
  gifts: GiftItem[];
}

interface PointsData {
  available: number;
  /** 服务端按最早到期批次计算的 30 天内即将过期积分（负余额时以可用余额封顶） */
  expiringSoon?: { points: number; date: string } | null;
  recent: PointsLedgerItem[];
}

interface PointsLedgerItem {
  id: string;
  type: string;
  amount: number;
  remaining: number | null;
  note: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/** 主视图「我的兑换记录」预览条数（更多记录进「查看全部」子视图） */
const RECORDS_PREVIEW_COUNT = 3;

/** 兑换好礼默认展示条数（超出显示「展开更多」） */
const GIFTS_PREVIEW_COUNT = 4;

/** 展开状态在会话内记忆（面板反复开关不重置） */
const SESSION_KEYS = {
  ledger: "nihplod:points:ledger-open",
  gifts: "nihplod:points:gifts-expanded",
} as const;

/** 兑换幂等键按商品持久化到 sessionStorage：刷新/重开面板后重试仍复用同一 requestId */
function redeemRequestKey(productId: string): string {
  return `nihplod:points:redeem-request:${productId}`;
}

function readRedeemRequestId(productId: string): string | null {
  try {
    return sessionStorage.getItem(redeemRequestKey(productId));
  } catch {
    return null;
  }
}

function storeRedeemRequestId(productId: string, requestId: string): void {
  try {
    sessionStorage.setItem(redeemRequestKey(productId), requestId);
  } catch {
    // 隐私模式等场景忽略
  }
}

function clearRedeemRequestId(productId: string): void {
  try {
    sessionStorage.removeItem(redeemRequestKey(productId));
  } catch {
    // 隐私模式等场景忽略
  }
}

const AFTER_SALES_WINDOW_DAYS = 7;
const RETURN_WINDOW_DAYS = 7;

function isWithinWindow(value: string | null | undefined, days: number): boolean {
  if (!value) return false;
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return false;
  return Date.now() - timestamp <= days * 24 * 60 * 60 * 1000;
}

interface AddressItem {
  id: string;
  recipient: string;
  phone: string;
  region: string;
  detail: string;
  isDefault: boolean;
}

const REDEMPTION_STATUS_ICONS: Record<RedemptionStatus, typeof Clock> = {
  PENDING: Clock,
  FULFILLED: CheckCircle2,
  COMPLETED: CheckCircle2,
  AFTER_SALES_REQUESTED: Clock,
  AFTER_SALES_APPROVED: Clock,
  AFTER_SALES_REJECTED: XCircle,
  RETURNING: Clock,
  RETURNED: CheckCircle2,
  REFUNDED: CheckCircle2,
  AFTER_SALES_CLOSED: XCircle,
  CANCELLED: XCircle,
};

const REDEMPTION_STATUS_STYLES: Record<RedemptionStatus, string> = {
  PENDING: "bg-amber-50 text-amber-600",
  FULFILLED: "bg-brand-primary/10 text-brand-primary",
  COMPLETED: "bg-emerald-50 text-emerald-700",
  AFTER_SALES_REQUESTED: "bg-amber-50 text-amber-600",
  AFTER_SALES_APPROVED: "bg-amber-50 text-amber-600",
  AFTER_SALES_REJECTED: "bg-red-50 text-red-600",
  RETURNING: "bg-brand-primary/10 text-brand-primary",
  RETURNED: "bg-emerald-50 text-emerald-700",
  REFUNDED: "bg-emerald-50 text-emerald-700",
  AFTER_SALES_CLOSED: "bg-stone-100 text-stone-500",
  CANCELLED: "bg-stone-100 text-stone-400",
};

const POINT_TYPE_LABELS: Record<string, string> = {
  CONSUME: "消费获得",
  REFUND: "退款冲正",
  BIRTHDAY: "生日礼遇",
  CHECKIN: "打卡奖励",
  REDEEM: "积分兑礼",
  REDEEM_REFUND: "兑换撤销退分",
  EXPIRE: "积分过期",
  ADJUST: "人工调整",
};

function formatDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${formatDate(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

/** 产品描述由富文本编辑器存为 HTML（如 <p>...</p>），卡片展示时剥离标签取纯文本 */
function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function PointsMallPanel() {
  const [giftsData, setGiftsData] = useState<GiftsData | null>(null);
  const [giftsLoading, setGiftsLoading] = useState(true);
  const [giftsExpanded, setGiftsExpanded] = useState(false);
  const [pointsData, setPointsData] = useState<PointsData | null>(null);
  const [pointsError, setPointsError] = useState(false);
  // 即将过期积分（加载时计算，避免渲染期调用 Date.now 触发 react-hooks/purity）
  const [expiringSoon, setExpiringSoon] = useState<{ points: number; date: number } | null>(null);
  const [showLedger, setShowLedger] = useState(false);
  // 完整积分流水（主视图只展示最近 20 条，这里支持分页加载全部历史）
  const [ledgerItems, setLedgerItems] = useState<PointsLedgerItem[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [loadingMoreLedger, setLoadingMoreLedger] = useState(false);
  const [hasMoreLedger, setHasMoreLedger] = useState(false);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerError, setLedgerError] = useState(false);
  // 兑换记录：无限滚动加载（初始 10 条，滚动到底自动加载更多）
  const [redemptions, setRedemptions] = useState<RedemptionRecord[]>([]);
  const [redemptionsLoading, setRedemptionsLoading] = useState(true);
  const [redemptionsError, setRedemptionsError] = useState(false);
  const [redemptionTotal, setRedemptionTotal] = useState(0);
  const [loadingMoreRedemptions, setLoadingMoreRedemptions] = useState(false);
  const [hasMoreRedemptions, setHasMoreRedemptions] = useState(false);
  const [confirmGift, setConfirmGift] = useState<GiftItem | null>(null);
  /** 当前打开详情抽屉的礼品（null 表示关闭） */
  const [detailGift, setDetailGift] = useState<GiftItem | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  const [afterSalesBusy, setAfterSalesBusy] = useState(false);
  const [afterSalesReasonInput, setAfterSalesReasonInput] = useState("");
  const [afterSalesImagesInput, setAfterSalesImagesInput] = useState<string[]>([]);
  const [afterSalesUploading, setAfterSalesUploading] = useState(false);
  // 兑换幂等键：在确认兑换视图时生成，网络超时/重试复用，避免重复扣分
  const [redeemRequestId, setRedeemRequestId] = useState<string | null>(null);
  const redeemRequestRef = useRef<{ productId: string; requestId: string } | null>(null);
  // 售后申请按订单复用 requestId，超时/重试不会因为换新 id 变成重复申请冲突
  const afterSalesRequestIdsRef = useRef<Map<string, string>>(new Map());
  const [addresses, setAddresses] = useState<AddressItem[]>([]);
  const [addressesLoading, setAddressesLoading] = useState(false);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [showNewAddress, setShowNewAddress] = useState(false);
  const [newRecipient, setNewRecipient] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newRegion, setNewRegion] = useState("");
  const [newDetail, setNewDetail] = useState("");
  const [creatingAddress, setCreatingAddress] = useState(false);
  // 面板视图：主视图 / 全部兑换记录 / 全部积分流水 / 兑换详情 / 确认兑换（整版淡入淡出）
  const [view, setView] = useState<"main" | "records" | "ledger" | "detail" | "redeem">("main");
  // 兑换详情返回目标（从主视图或全部记录进入）
  const [detailFrom, setDetailFrom] = useState<"main" | "records">("main");
  const [selectedRedemption, setSelectedRedemption] = useState<RedemptionRecord | null>(null);
  const [tracking, setTracking] = useState<TrackingData | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [copiedWaybill, setCopiedWaybill] = useState(false);
  // 兑换成功面板内提示（自动消失）
  const [redeemSuccess, setRedeemSuccess] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { success, error: showError } = useToast();

  const loadGiftsData = useCallback(async () => {
    try {
      const res = await fetchWithAuth("/api/user/points/gifts");
      const data = await res.json();
      if (data.success) {
        setGiftsData(data.data);
      }
    } catch {
      // 加载失败静默（面板展示失败态，可刷新重试）
    } finally {
      setGiftsLoading(false);
    }
  }, []);

  const loadPointsData = useCallback(async () => {
    setPointsError(false);
    try {
      const res = await fetchWithAuth("/api/user/points");
      const data = await res.json();
      if (data.success) {
        const points = data.data as PointsData;
        setPointsData(points);
        const soon = points.expiringSoon;
        setExpiringSoon(
          soon && soon.points > 0
            ? { points: soon.points, date: new Date(soon.date).getTime() }
            : null
        );
      } else {
        setPointsError(true);
      }
    } catch {
      // 失败态由 UI 呈现（可重试）
      setPointsError(true);
    }
  }, []);

  /** 加载全部积分流水第一页 */
  const loadLedger = useCallback(async () => {
    setLedgerLoading(true);
    setLedgerError(false);
    try {
      const data = await apiGet<{
        items: PointsLedgerItem[];
        hasMore: boolean;
        total: number;
      }>("/api/user/points/ledger", { offset: "0" });
      setLedgerItems(data.items);
      setHasMoreLedger(data.hasMore);
      setLedgerTotal(data.total);
    } catch {
      setLedgerError(true);
    } finally {
      setLedgerLoading(false);
    }
  }, []);

  /** 加载更多积分流水 */
  const loadMoreLedger = useCallback(async () => {
    if (loadingMoreLedger || !hasMoreLedger) return;
    setLoadingMoreLedger(true);
    try {
      const data = await apiGet<{ items: PointsLedgerItem[]; hasMore: boolean }>(
        "/api/user/points/ledger",
        { offset: String(ledgerItems.length) }
      );
      setLedgerItems((prev) => [...prev, ...data.items]);
      setHasMoreLedger(data.hasMore);
    } catch {
      // 静默失败，滚动可重试
    } finally {
      setLoadingMoreLedger(false);
    }
  }, [loadingMoreLedger, hasMoreLedger, ledgerItems.length]);

  /** 重置加载兑换记录（offset=0） */
  const loadRedemptions = useCallback(async () => {
    setRedemptionsLoading(true);
    setRedemptionsError(false);
    try {
      const data = await apiGet<{
        redemptions: RedemptionRecord[];
        hasMore: boolean;
        total: number;
      }>("/api/user/points/redemptions", { offset: "0" });
      setRedemptions(data.redemptions);
      setHasMoreRedemptions(data.hasMore);
      setRedemptionTotal(data.total);
    } catch {
      // 失败态由 UI 呈现（可重试）
      setRedemptionsError(true);
    } finally {
      setRedemptionsLoading(false);
    }
  }, []);

  /** 滚动到底加载更多兑换记录（追加） */
  const loadMoreRedemptions = useCallback(async () => {
    if (loadingMoreRedemptions || !hasMoreRedemptions) return;
    setLoadingMoreRedemptions(true);
    try {
      const data = await apiGet<{ redemptions: RedemptionRecord[]; hasMore: boolean }>(
        "/api/user/points/redemptions",
        { offset: String(redemptions.length) }
      );
      setRedemptions((prev) => [...prev, ...data.redemptions]);
      setHasMoreRedemptions(data.hasMore);
    } catch {
      // 静默失败，滚动可重试
    } finally {
      setLoadingMoreRedemptions(false);
    }
  }, [loadingMoreRedemptions, hasMoreRedemptions, redemptions.length]);

  /** 滚动到底部附近时自动加载更多（仅在「全部记录/全部流水」子视图触发） */
  const handleScroll = () => {
    if (view !== "records" && view !== "ledger") return;
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200) {
      if (view === "records") void loadMoreRedemptions();
      else void loadMoreLedger();
    }
  };

  const loadAddresses = useCallback(async () => {
    setAddressesLoading(true);
    try {
      const data = await apiGet<{ addresses: AddressItem[] }>("/api/user/addresses");
      setAddresses(data.addresses);
      // 默认选中默认地址（无默认则选第一条）
      setSelectedAddressId((prev) => {
        if (prev && data.addresses.some((a) => a.id === prev)) return prev;
        return data.addresses.find((a) => a.isDefault)?.id ?? data.addresses[0]?.id ?? null;
      });
    } catch {
      // 加载失败静默，用户可内联新增
    } finally {
      setAddressesLoading(false);
    }
  }, []);

  /** 打开兑换详情：有运单号时拉取物流轨迹（记录来源视图，返回时回到原处） */
  const openRedemptionDetail = (r: RedemptionRecord, from: "main" | "records" = "main") => {
    setSelectedRedemption(r);
    setDetailFrom(from);
    setView("detail");
    setTracking(null);
    setCopiedWaybill(false);
    setAfterSalesReasonInput("");
    setAfterSalesImagesInput([]);
    if (r.waybillNo) {
      void loadTracking(r.id);
    }
  };

  /** 一键复制快递单号 */
  const copyWaybill = async () => {
    if (!selectedRedemption?.waybillNo) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(selectedRedemption.waybillNo);
      } else {
        // 非安全上下文降级：选中文本让用户手动复制
        showError("当前环境不支持一键复制，请长按运单号手动复制");
        return;
      }
      setCopiedWaybill(true);
      setTimeout(() => setCopiedWaybill(false), 1500);
    } catch {
      showError("复制失败，请手动复制");
    }
  };

  /** 拉取物流轨迹（顺丰丰桥） */
  const loadTracking = useCallback(async (redemptionId: string) => {
    setTrackingLoading(true);
    try {
      const res = await fetchWithAuth(`/api/user/points/redemptions/${redemptionId}/tracking`);
      const data = await res.json();
      if (data.success) {
        setTracking(data.data);
      } else {
        setTracking(null);
      }
    } catch {
      setTracking(null);
    } finally {
      setTrackingLoading(false);
    }
  }, []);

  const refreshAfterSales = useCallback(
    async (redemptionId: string) => {
      await Promise.all([loadRedemptions(), loadPointsData(), loadGiftsData()]);
      const detail = await apiGet<RedemptionRecord>(
        `/api/user/points/redemptions/${redemptionId}`
      ).catch(() => null);
      if (detail) setSelectedRedemption(detail);
    },
    [loadRedemptions, loadPointsData, loadGiftsData]
  );

  const confirmReceipt = async (redemption: RedemptionRecord) => {
    if (!window.confirm("确认已收到商品？确认后订单将完成。")) return;
    setAfterSalesBusy(true);
    try {
      await apiPost(`/api/user/points/redemptions/${redemption.id}/confirm`);
      success("已确认收货");
      await refreshAfterSales(redemption.id);
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "确认收货失败");
      // 响应丢失/状态已变化时同步真实状态，避免用户停留在旧按钮反复重试
      await refreshAfterSales(redemption.id).catch(() => undefined);
    } finally {
      setAfterSalesBusy(false);
    }
  };

  const uploadAfterSalesImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setAfterSalesUploading(true);
    try {
      const selected = Array.from(files).slice(0, 3 - afterSalesImagesInput.length);
      for (const file of selected) {
        if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) {
          showError("仅支持不超过 10MB 的图片");
          continue;
        }
        const formData = new FormData();
        formData.append("file", file);
        const response = await fetchWithAuth("/api/user/spent-adjustments/upload", {
          method: "POST",
          body: formData,
        });
        const result = await response.json();
        if (!response.ok || !result.success) {
          throw new Error(result.error?.message || "凭证上传失败");
        }
        setAfterSalesImagesInput((current) => [...current, result.data.url]);
      }
    } catch (error) {
      showError(error instanceof Error ? error.message : "凭证上传失败");
    } finally {
      setAfterSalesUploading(false);
    }
  };

  const applyAfterSales = async (redemption: RedemptionRecord) => {
    const reason = afterSalesReasonInput.trim();
    if (!reason) {
      showError("请填写售后原因");
      return;
    }
    setAfterSalesBusy(true);
    try {
      let requestId = afterSalesRequestIdsRef.current.get(redemption.id);
      if (!requestId) {
        requestId = createClientRequestId();
        afterSalesRequestIdsRef.current.set(redemption.id, requestId);
      }
      await apiPost(`/api/user/points/redemptions/${redemption.id}/after-sales`, {
        requestId,
        reason,
        images: afterSalesImagesInput,
      });
      afterSalesRequestIdsRef.current.delete(redemption.id);
      success("售后申请已提交");
      setAfterSalesReasonInput("");
      setAfterSalesImagesInput([]);
      await refreshAfterSales(redemption.id);
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "售后申请失败");
      // 首次提交可能已成功但响应丢失；失败后刷新详情与余额，服务端 requestId 重放保持幂等
      await refreshAfterSales(redemption.id).catch(() => undefined);
    } finally {
      setAfterSalesBusy(false);
    }
  };

  const submitReturnWaybill = async (redemption: RedemptionRecord) => {
    const waybillNo = window.prompt("请填写退回商品的运单号（顺丰）");
    if (!waybillNo?.trim()) return;
    setAfterSalesBusy(true);
    try {
      await apiPost(`/api/user/points/redemptions/${redemption.id}/after-sales/return`, {
        waybillNo: waybillNo.trim(),
        carrier: "SF",
      });
      success("退回运单已提交");
      await refreshAfterSales(redemption.id);
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "提交退回运单失败");
    } finally {
      setAfterSalesBusy(false);
    }
  };

  /** 打开兑换确认视图：加载地址并预选默认地址 */
  const openRedeem = (g: GiftItem) => {
    setConfirmGift(g);
    // 离开确认页不丢幂等键：同商品再次进入优先复用 sessionStorage 中的 requestId，
    // 避免上次请求超时但服务端已成功时（或页面刷新后）重复扣分
    const existing = redeemRequestRef.current;
    const requestId =
      existing?.productId === g.id
        ? existing.requestId
        : (readRedeemRequestId(g.id) ?? createClientRequestId());
    redeemRequestRef.current = { productId: g.id, requestId };
    storeRedeemRequestId(g.id, requestId);
    setRedeemRequestId(requestId);
    setShowNewAddress(false);
    setNewRecipient("");
    setNewPhone("");
    setNewRegion("");
    setNewDetail("");
    setView("redeem");
    void loadAddresses();
  };

  const handleRedeem = async () => {
    if (!confirmGift) return;
    // 同一确认视图内复用幂等键：首次请求超时但实际成功时，重试不会重复扣分
    const requestId =
      redeemRequestId ??
      redeemRequestRef.current?.requestId ??
      readRedeemRequestId(confirmGift.id) ??
      createClientRequestId();
    if (!redeemRequestId) setRedeemRequestId(requestId);
    redeemRequestRef.current = { productId: confirmGift.id, requestId };
    storeRedeemRequestId(confirmGift.id, requestId);

    setRedeeming(true);
    try {
      let addressId = selectedAddressId;

      // 内联新增地址：先创建地址再兑换
      if (showNewAddress) {
        if (!newRecipient.trim()) {
          showError("请填写收货人姓名");
          setRedeeming(false);
          return;
        }
        if (!/^1[3-9]\d{9}$/.test(newPhone)) {
          showError("请输入正确的手机号");
          setRedeeming(false);
          return;
        }
        if (!newRegion.trim()) {
          showError("请填写省市区");
          setRedeeming(false);
          return;
        }
        if (!newDetail.trim()) {
          showError("请填写详细地址");
          setRedeeming(false);
          return;
        }
        setCreatingAddress(true);
        try {
          const created = await apiPost<{ address: AddressItem }>("/api/user/addresses", {
            recipient: newRecipient.trim(),
            phone: newPhone,
            region: newRegion.trim(),
            detail: newDetail.trim(),
            // 地址簿为空时后端自动设为默认
          });
          addressId = created.address.id;
          // 记录新地址并退出“新增”态：网络重试时不会重复创建地址
          setAddresses((prev) => [...prev, created.address]);
          setSelectedAddressId(created.address.id);
          setShowNewAddress(false);
        } finally {
          setCreatingAddress(false);
        }
      }

      if (!addressId) {
        showError("请选择收货地址");
        setRedeeming(false);
        return;
      }

      await apiPost("/api/user/points/redeem", {
        productId: confirmGift.id,
        addressId,
        requestId,
        expectedPoints: confirmGift.cost ?? undefined,
      });
      clearRedeemRequestId(confirmGift.id);
      redeemRequestRef.current = null;
      setRedeemRequestId(null);
      setConfirmGift(null);
      setShowNewAddress(false);
      setView("main");
      // 面板内成功提示（5 秒后自动消失）
      setRedeemSuccess(true);
      await loadPointsData();
      await loadGiftsData();
      await loadRedemptions();
    } catch (e) {
      if (e instanceof ApiError && e.code === "PRICE_CHANGED") {
        // 价格/等级在确认期间变化：更新确认页成本，让用户按新积分再确认
        const latest = (e.data as { points?: number } | undefined)?.points;
        if (latest && confirmGift) {
          setConfirmGift({ ...confirmGift, cost: latest });
        }
        showError(e.message);
        void loadGiftsData();
        return;
      }
      if (e instanceof ApiError && e.code === "INSUFFICIENT") {
        void loadPointsData();
      }
      showError(e instanceof Error ? e.message : "兑换失败，请稍后重试");
    } finally {
      setRedeeming(false);
    }
  };

  useEffect(() => {
    deferInEffect(loadGiftsData);
    deferInEffect(loadPointsData);
    deferInEffect(loadRedemptions);
  }, [loadGiftsData, loadPointsData, loadRedemptions]);

  // 视图切换时回到顶部：整版内容淡入淡出后高度变化，避免停留在旧滚动位置
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [view]);

  // 兑换成功提示 5 秒后自动消失
  useEffect(() => {
    if (!redeemSuccess) return;
    const timer = setTimeout(() => setRedeemSuccess(false), 5000);
    return () => clearTimeout(timer);
  }, [redeemSuccess]);

  // 会话内记忆展开状态（明细 / 礼品展开），面板反复开关不重置。
  // 用 deferInEffect 延迟一个微任务，满足 react-hooks/set-state-in-effect 规则。
  useEffect(() => {
    deferInEffect(() => {
      try {
        if (sessionStorage.getItem(SESSION_KEYS.ledger) === "1") setShowLedger(true);
        if (sessionStorage.getItem(SESSION_KEYS.gifts) === "1") setGiftsExpanded(true);
      } catch {
        // 隐私模式等场景忽略
      }
    });
  }, []);

  const toggleLedger = () => {
    const next = !showLedger;
    setShowLedger(next);
    try {
      sessionStorage.setItem(SESSION_KEYS.ledger, next ? "1" : "0");
    } catch {
      // 忽略存储失败
    }
  };

  const toggleGiftsExpanded = () => {
    const next = !giftsExpanded;
    setGiftsExpanded(next);
    try {
      sessionStorage.setItem(SESSION_KEYS.gifts, next ? "1" : "0");
    } catch {
      // 忽略存储失败
    }
  };

  /** 主视图预览：兑换记录仅展示最近 N 条 */
  const previewRedemptions = redemptions.slice(0, RECORDS_PREVIEW_COUNT);
  /** 兑换好礼：默认展示 N 条，可展开更多 */
  const visibleGifts = giftsData
    ? giftsExpanded
      ? giftsData.gifts
      : giftsData.gifts.slice(0, GIFTS_PREVIEW_COUNT)
    : [];
  const hiddenGiftsCount = giftsData
    ? Math.max(0, giftsData.gifts.length - GIFTS_PREVIEW_COUNT)
    : 0;
  /** 兑换记录列表（主视图预览与全部记录子视图复用） */
  const renderRedemptionList = (items: RedemptionRecord[], from: "main" | "records") => (
    <div className="space-y-2">
      {items.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-3 text-xs">
          <span className="min-w-0 truncate text-stone-600">
            {r.productName}
            <span className="ml-2 text-stone-400">{r.points.toLocaleString()} 积分</span>
          </span>
          <span className="flex shrink-0 items-center gap-3">
            <span className="text-stone-400">{formatDate(r.createdAt)}</span>
            <button
              type="button"
              onClick={() => openRedemptionDetail(r, from)}
              className="py-1 text-brand-primary transition-opacity hover:opacity-70 active:opacity-60"
            >
              查看
            </button>
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <>
      <PanelShell
        title="积分商城"
        testId="panel-mall"
        scrollRef={scrollRef}
        onScroll={handleScroll}
      >
        <AnimatePresence mode="wait" initial={false}>
          {view === "main" ? (
            <m.div
              key="main"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
            >
              {/* 兑换成功提示（面板内，可手动关闭，5 秒自动消失） */}
              {redeemSuccess && (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-brand-primary/20 bg-brand-primary/5 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-brand-primary" />
                    <p className="text-xs text-stone-700">
                      兑换成功，我们将尽快为您安排发货，可在「我的兑换记录」中查看进度
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRedeemSuccess(false)}
                    aria-label="关闭提示"
                    className="shrink-0 text-stone-400 transition-colors hover:text-stone-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {/* 积分余额概览：右下角渐隐水印（Sparkles，向卡片内部淡出，纯装饰） */}
              <div className="relative overflow-hidden rounded-xl border border-stone-200/60 bg-white/40 p-5">
                <Sparkles
                  aria-hidden
                  strokeWidth={1}
                  className="pointer-events-none absolute -bottom-6 -right-6 h-28 w-28 text-brand-primary/[0.05] [-webkit-mask-image:linear-gradient(to_top_left,black,transparent_75%)] [mask-image:linear-gradient(to_top_left,black,transparent_75%)]"
                />
                <div className="relative flex items-center justify-between">
                  <h4 className="text-sm font-medium text-stone-700">积分余额</h4>
                  <button
                    type="button"
                    onClick={toggleLedger}
                    aria-expanded={showLedger}
                    className="flex items-center gap-0.5 rounded-full border border-stone-200 px-3 py-1.5 text-xs font-light text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-800 active:opacity-70"
                  >
                    明细
                    <ChevronRight
                      className={`h-3 w-3 transition-transform duration-200 ${showLedger ? "rotate-90" : ""}`}
                    />
                  </button>
                </div>
                <div className="relative mt-4 flex items-baseline gap-1.5">
                  <p className="text-3xl font-light text-stone-800">
                    {giftsData ? giftsData.available.toLocaleString() : "—"}
                  </p>
                  <span className="text-xs text-stone-400">积分</span>
                </div>

                {giftsData && giftsData.available < 0 && (
                  <p className="relative mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-700">
                    当前积分为负，通常由消费退款冲正产生；后续消费获得的积分会优先抵扣，抵扣完成后即可继续兑换礼品。
                  </p>
                )}

                {/* 即将过期提醒（常显，不依赖明细展开） */}
                {expiringSoon && (
                  <p className="relative mt-3 flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    {expiringSoon.points.toLocaleString()} 积分将于{" "}
                    {formatDate(new Date(expiringSoon.date).toISOString())} 过期，请尽快使用
                  </p>
                )}

                {/* 积分明细（可折叠，高度过渡动画） */}
                <AnimatePresence initial={false}>
                  {showLedger && (
                    <m.div
                      key="ledger"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.22, ease: "easeOut" }}
                      className="relative overflow-hidden"
                    >
                      <div className="relative mt-4 border-t border-stone-200/60 pt-3">
                        {pointsError ? (
                          <div className="flex items-center justify-center gap-2 py-4 text-xs text-stone-400">
                            明细加载失败
                            <button
                              type="button"
                              onClick={() => void loadPointsData()}
                              className="text-brand-primary transition-opacity hover:opacity-70"
                            >
                              重试
                            </button>
                          </div>
                        ) : !pointsData ? (
                          <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-stone-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 明细加载中...
                          </div>
                        ) : pointsData.recent.length === 0 ? (
                          <p className="py-4 text-center text-xs text-stone-400">暂无积分明细</p>
                        ) : (
                          <>
                            <div className="space-y-2">
                              {pointsData.recent.map((r) => (
                                <div
                                  key={r.id}
                                  className="flex items-center justify-between gap-3 text-xs"
                                >
                                  <span className="min-w-0 truncate text-stone-500">
                                    {POINT_TYPE_LABELS[r.type] ?? r.type}
                                    {r.note &&
                                    (r.type === "CONSUME" ||
                                      r.type === "CHECKIN" ||
                                      r.type === "ADJUST")
                                      ? `（${r.note.slice(0, 20)}）`
                                      : ""}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-3">
                                    <span className="text-stone-400">
                                      {formatDate(r.createdAt)}
                                    </span>
                                    <span
                                      className={`font-medium ${r.amount >= 0 ? "text-stone-700" : "text-stone-400"}`}
                                    >
                                      {r.amount >= 0 ? "+" : ""}
                                      {r.amount.toLocaleString()}
                                    </span>
                                  </span>
                                </div>
                              ))}
                            </div>
                            <div className="mt-3 flex justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setView("ledger");
                                  void loadLedger();
                                }}
                                className="inline-flex items-center gap-0.5 rounded-full border border-stone-200 bg-white/40 px-3 py-1 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-800 active:opacity-70"
                              >
                                查看全部明细
                                <ChevronRight className="h-3 w-3" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    </m.div>
                  )}
                </AnimatePresence>
              </div>

              {/* 兑换好礼 */}
              <div className="mt-6 rounded-xl border border-stone-200/60 bg-white/40 p-5">
                <div className="flex items-center justify-between">
                  <h4 className="flex items-center gap-1.5 text-sm font-medium text-stone-700">
                    <Gift className="h-4 w-4" />
                    兑换好礼
                  </h4>
                  {giftsData && giftsData.redeemRate !== null && (
                    <p className="text-xs text-stone-400">按当前会员等级折算所需积分</p>
                  )}
                </div>

                {giftsLoading ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-stone-300" />
                  </div>
                ) : !giftsData ? (
                  <p className="py-6 text-center text-xs text-stone-400">
                    礼品加载失败，请稍后重试
                  </p>
                ) : giftsData.redeemRate === null ? (
                  <div className="flex items-center justify-center gap-1.5 py-6 text-xs text-stone-400">
                    <Lock className="h-3.5 w-3.5" />
                    升级银卡会员解锁积分兑换
                  </div>
                ) : giftsData.gifts.length === 0 ? (
                  <p className="py-6 text-center text-xs text-stone-400">暂无上架礼品</p>
                ) : (
                  <>
                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {visibleGifts.map((g) => (
                        <div
                          key={g.id}
                          className="flex flex-col justify-between rounded-xl border border-stone-200/60 bg-white/60 p-4"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => setDetailGift(g)}
                              aria-label={`查看「${g.name}」详情`}
                              className="group flex min-w-0 items-center gap-3 text-left"
                            >
                              {g.image && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={g.image}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="h-12 w-12 shrink-0 rounded-lg border border-stone-200/60 bg-brand-beige/30 object-cover"
                                />
                              )}
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-stone-800 transition-colors group-hover:text-brand-primary">
                                  {g.name}
                                </p>
                                {g.description && (
                                  <p className="mt-1 line-clamp-2 text-xs text-stone-400">
                                    {stripHtml(g.description)}
                                  </p>
                                )}
                              </div>
                            </button>
                            <span className="shrink-0 text-xs text-stone-400">
                              价格 ¥{g.priceYuan.toLocaleString()}
                            </span>
                          </div>
                          <div className="mt-3 flex items-center justify-between">
                            <span className="text-sm font-medium text-stone-700">
                              {g.cost?.toLocaleString()} 积分
                            </span>
                            <button
                              type="button"
                              disabled={!g.affordable || g.stock === 0}
                              onClick={() => openRedeem(g)}
                              className="rounded-full bg-brand-primary px-4 py-2 text-xs text-white transition-colors hover:bg-[#0d3b5c] active:opacity-80 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400"
                            >
                              {g.stock === 0 ? "已兑完" : g.affordable ? "兑换" : "积分不足"}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {giftsData.gifts.length > GIFTS_PREVIEW_COUNT && (
                      <button
                        type="button"
                        onClick={toggleGiftsExpanded}
                        aria-expanded={giftsExpanded}
                        className="mx-auto mt-3 flex items-center gap-1 rounded-full border border-stone-200 px-4 py-1.5 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-800 active:opacity-70"
                      >
                        {giftsExpanded ? "收起" : `展开更多（还有 ${hiddenGiftsCount} 件）`}
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform duration-200 ${giftsExpanded ? "rotate-180" : ""}`}
                        />
                      </button>
                    )}
                  </>
                )}

                {/* 我的兑换记录：主视图仅预览最近 N 条，更多记录进「查看全部」 */}
                <div className="mt-4 border-t border-stone-200/60 pt-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-stone-500">
                      我的兑换记录
                      {redemptionTotal > 0 && (
                        <span className="ml-1 font-normal text-stone-400">
                          （{redemptionTotal}）
                        </span>
                      )}
                    </p>
                    {redemptionTotal > RECORDS_PREVIEW_COUNT && (
                      <button
                        type="button"
                        onClick={() => setView("records")}
                        className="inline-flex items-center gap-0.5 rounded-full border border-stone-200 bg-white/40 px-3 py-1 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-800 active:opacity-70"
                      >
                        查看全部
                        <ChevronRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  {redemptionsLoading && redemptions.length === 0 ? (
                    <div className="flex items-center gap-1.5 py-3 text-xs text-stone-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> 记录加载中...
                    </div>
                  ) : redemptionsError && redemptions.length === 0 ? (
                    <div className="flex items-center gap-2 py-3 text-xs text-stone-400">
                      记录加载失败
                      <button
                        type="button"
                        onClick={() => void loadRedemptions()}
                        className="text-brand-primary transition-opacity hover:opacity-70"
                      >
                        重试
                      </button>
                    </div>
                  ) : redemptions.length === 0 ? (
                    <p className="py-2 text-xs text-stone-400">暂无兑换记录</p>
                  ) : (
                    renderRedemptionList(previewRedemptions, "main")
                  )}
                </div>
              </div>
            </m.div>
          ) : view === "detail" ? (
            selectedRedemption && (
              <m.div
                key="redemption-detail"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-lg font-medium text-stone-800">兑换详情</h4>
                  <button
                    type="button"
                    onClick={() => setView(detailFrom)}
                    className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white/40 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-900"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    返回
                  </button>
                </div>

                <div className="mt-4 rounded-xl border border-stone-200/60 bg-white/40 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-lg font-medium text-stone-800">
                      {selectedRedemption.productName}
                    </p>
                    {(() => {
                      const StatusIcon = REDEMPTION_STATUS_ICONS[selectedRedemption.status];
                      return (
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${REDEMPTION_STATUS_STYLES[selectedRedemption.status]}`}
                        >
                          <StatusIcon className="h-3 w-3" />
                          {REDEMPTION_STATUS_LABELS[selectedRedemption.status]}
                        </span>
                      );
                    })()}
                  </div>

                  <div className="mt-4 space-y-2.5 border-t border-stone-200/60 pt-4 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-stone-400">消耗积分</span>
                      <span className="font-medium text-stone-700">
                        {selectedRedemption.points.toLocaleString()} 积分
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-stone-400">参考价格</span>
                      <span className="text-stone-700">
                        ¥{selectedRedemption.priceYuan.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-stone-400">兑换时间</span>
                      <span className="text-stone-700">
                        {formatDate(selectedRedemption.createdAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-stone-400">订单状态</span>
                      <span className="text-stone-700">
                        {REDEMPTION_STATUS_LABELS[selectedRedemption.status]}
                        {selectedRedemption.fulfilledAt &&
                        selectedRedemption.status !== "PENDING" &&
                        selectedRedemption.status !== "CANCELLED"
                          ? ` · ${formatDateTime(selectedRedemption.fulfilledAt)}`
                          : ""}
                      </span>
                    </div>
                    {selectedRedemption.status === "PENDING" &&
                      selectedRedemption.protectionActive &&
                      selectedRedemption.fulfillableAt && (
                        <p className="rounded-lg bg-amber-50 px-3 py-2 text-left text-xs leading-relaxed text-amber-700">
                          {selectedRedemption.protectionDays ?? 0} 天履约保护期内暂不发货，预计{" "}
                          {formatDateTime(selectedRedemption.fulfillableAt)} 后可安排履约。
                        </p>
                      )}
                    {selectedRedemption.afterSalesReason && (
                      <div className="flex items-start justify-between gap-4">
                        <span className="shrink-0 text-stone-400">售后原因</span>
                        <span className="text-right text-stone-700">
                          {selectedRedemption.afterSalesReason}
                        </span>
                      </div>
                    )}
                    {selectedRedemption.afterSalesReviewNote && (
                      <div className="flex items-start justify-between gap-4">
                        <span className="shrink-0 text-stone-400">售后进度</span>
                        <span className="text-right text-stone-700">
                          {selectedRedemption.afterSalesReviewNote}
                        </span>
                      </div>
                    )}
                    {selectedRedemption.afterSalesImages &&
                      selectedRedemption.afterSalesImages.length > 0 && (
                        <div>
                          <p className="mb-2 text-stone-400">售后凭证</p>
                          <div className="flex flex-wrap gap-2">
                            {selectedRedemption.afterSalesImages.map((image, index) => (
                              <a
                                key={image}
                                href={receiptImageSrc(image, "user")}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={receiptImageSrc(image, "user")}
                                  alt={`售后凭证 ${index + 1}`}
                                  className="h-16 w-16 rounded-lg border border-stone-200 object-cover"
                                />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    {selectedRedemption.refundedPoints ? (
                      <div className="flex items-center justify-between">
                        <span className="text-stone-400">已退积分</span>
                        <span className="text-emerald-700">
                          +{selectedRedemption.refundedPoints.toLocaleString()}
                        </span>
                      </div>
                    ) : null}
                    {selectedRedemption.returnWaybillNo && (
                      <div className="flex items-start justify-between gap-4">
                        <span className="shrink-0 text-stone-400">退回物流</span>
                        <span className="text-right text-stone-700">
                          {selectedRedemption.returnCarrier === "SF" ? "顺丰速运" : "快递"} ·{" "}
                          {selectedRedemption.returnWaybillNo}
                          {selectedRedemption.returnShippedAt && (
                            <span className="mt-0.5 block text-stone-500">
                              寄出：{formatDateTime(selectedRedemption.returnShippedAt)}
                            </span>
                          )}
                          {selectedRedemption.returnReceivedAt && (
                            <span className="mt-0.5 block text-stone-500">
                              签收：{formatDateTime(selectedRedemption.returnReceivedAt)}
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {selectedRedemption.address && (
                      <div className="flex items-start justify-between gap-4">
                        <span className="shrink-0 text-stone-400">收货信息</span>
                        <span className="text-right text-stone-700">
                          {selectedRedemption.recipient}
                          {selectedRedemption.phone && (
                            <span className="ml-2 text-stone-400">{selectedRedemption.phone}</span>
                          )}
                          <span className="mt-0.5 block text-stone-500">
                            {selectedRedemption.address}
                          </span>
                        </span>
                      </div>
                    )}

                    {(selectedRedemption.status === "FULFILLED" ||
                      selectedRedemption.status === "COMPLETED" ||
                      selectedRedemption.status === "AFTER_SALES_REJECTED") &&
                      isWithinWindow(selectedRedemption.fulfilledAt, AFTER_SALES_WINDOW_DAYS) && (
                        <div className="space-y-3 border-t border-stone-200/60 pt-4">
                          <label className="block text-xs text-stone-500">
                            售后原因
                            <textarea
                              value={afterSalesReasonInput}
                              onChange={(event) => setAfterSalesReasonInput(event.target.value)}
                              maxLength={500}
                              rows={3}
                              placeholder="请描述商品破损、错发或其他问题"
                              className="mt-1 w-full resize-y rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-700"
                            />
                          </label>
                          <div>
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-stone-300 px-3 py-1.5 text-xs text-stone-600">
                              <ImagePlus className="h-3.5 w-3.5" />
                              {afterSalesUploading ? "上传中..." : "上传凭证（最多 3 张）"}
                              <input
                                type="file"
                                accept="image/*"
                                multiple
                                className="hidden"
                                disabled={afterSalesUploading || afterSalesImagesInput.length >= 3}
                                onChange={(event) => {
                                  void uploadAfterSalesImages(event.target.files);
                                  event.target.value = "";
                                }}
                              />
                            </label>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {afterSalesImagesInput.map((image, index) => (
                                <div key={image} className="relative">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={receiptImageSrc(image, "user")}
                                    alt={`待提交凭证 ${index + 1}`}
                                    className="h-16 w-16 rounded-lg border border-stone-200 object-cover"
                                  />
                                  <button
                                    type="button"
                                    aria-label={`移除凭证 ${index + 1}`}
                                    onClick={() =>
                                      setAfterSalesImagesInput((current) =>
                                        current.filter((value) => value !== image)
                                      )
                                    }
                                    className="absolute -right-1 -top-1 rounded-full bg-stone-700 p-0.5 text-white"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}

                    {(selectedRedemption.status === "FULFILLED" ||
                      selectedRedemption.status === "COMPLETED" ||
                      selectedRedemption.status === "AFTER_SALES_REJECTED" ||
                      selectedRedemption.status === "AFTER_SALES_APPROVED") && (
                      <div className="flex flex-wrap gap-2 border-t border-stone-200/60 pt-4">
                        {selectedRedemption.status === "FULFILLED" && (
                          <button
                            type="button"
                            disabled={afterSalesBusy}
                            onClick={() => void confirmReceipt(selectedRedemption)}
                            className="rounded-full bg-brand-primary px-3 py-1.5 text-xs text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            确认收货
                          </button>
                        )}
                        {(selectedRedemption.status === "FULFILLED" ||
                          selectedRedemption.status === "COMPLETED" ||
                          selectedRedemption.status === "AFTER_SALES_REJECTED") &&
                          isWithinWindow(
                            selectedRedemption.fulfilledAt,
                            AFTER_SALES_WINDOW_DAYS
                          ) && (
                            <button
                              type="button"
                              disabled={
                                afterSalesBusy ||
                                afterSalesUploading ||
                                !afterSalesReasonInput.trim()
                              }
                              onClick={() => void applyAfterSales(selectedRedemption)}
                              className="rounded-full border border-stone-300 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:bg-stone-50 disabled:opacity-50"
                            >
                              申请售后
                            </button>
                          )}
                        {selectedRedemption.status === "AFTER_SALES_APPROVED" &&
                          isWithinWindow(
                            selectedRedemption.afterSalesApprovedAt,
                            RETURN_WINDOW_DAYS
                          ) && (
                            <button
                              type="button"
                              disabled={afterSalesBusy}
                              onClick={() => void submitReturnWaybill(selectedRedemption)}
                              className="rounded-full border border-stone-300 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:bg-stone-50 disabled:opacity-50"
                            >
                              填写退回运单
                            </button>
                          )}
                      </div>
                    )}

                    {/* 物流轨迹（有运单号时查询丰桥轨迹） */}
                    {selectedRedemption.waybillNo && (
                      <div className="border-t border-stone-200/60 pt-4">
                        <p className="mb-3 flex items-center gap-2 text-xs font-medium tracking-wide text-stone-500">
                          物流轨迹
                          <span className="font-normal text-stone-400">
                            {selectedRedemption.carrier === "SF" ? "顺丰速运" : "快递"} ·{" "}
                            {selectedRedemption.waybillNo}
                          </span>
                          <button
                            type="button"
                            onClick={() => void copyWaybill()}
                            className="inline-flex items-center gap-0.5 rounded-full border border-stone-200 px-2 py-0.5 text-[10px] text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-800"
                          >
                            {copiedWaybill ? (
                              <Check className="h-3 w-3 text-brand-primary" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {copiedWaybill ? "已复制" : "复制"}
                          </button>
                        </p>

                        {trackingLoading ? (
                          <div className="flex items-center gap-1.5 py-3 text-xs text-stone-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> 轨迹查询中...
                          </div>
                        ) : tracking &&
                          tracking.supported &&
                          tracking.routes &&
                          tracking.routes.length > 0 ? (
                          <div>
                            {[...tracking.routes].reverse().map((r, i) => (
                              <div key={i} className="relative flex gap-3 pb-4 last:pb-0">
                                {i < tracking.routes!.length - 1 && (
                                  <span className="absolute left-[5px] top-4 h-full w-px bg-stone-200" />
                                )}
                                <span
                                  className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${
                                    i === 0 ? "bg-brand-primary" : "bg-stone-300"
                                  }`}
                                />
                                <div className="min-w-0">
                                  <p className="text-xs leading-relaxed text-stone-700">
                                    {r.description}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-stone-400">
                                    {r.location ? `${r.location} · ` : ""}
                                    {formatDateTime(r.time)}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : tracking && tracking.error ? (
                          <div className="flex items-center gap-3 py-2">
                            <p className="text-xs text-stone-400">{tracking.error}</p>
                            <button
                              type="button"
                              onClick={() => void loadTracking(selectedRedemption.id)}
                              className="text-xs text-brand-primary transition-opacity hover:opacity-70"
                            >
                              重试
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              </m.div>
            )
          ) : view === "ledger" ? (
            <m.div
              key="ledger"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-lg font-medium text-stone-800">
                  积分明细
                  {ledgerTotal > 0 && (
                    <span className="ml-1.5 text-sm font-normal text-stone-400">
                      （{ledgerTotal}）
                    </span>
                  )}
                </h4>
                <button
                  type="button"
                  onClick={() => setView("main")}
                  className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white/40 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-900"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回
                </button>
              </div>

              <div className="mt-4 rounded-xl border border-stone-200/60 bg-white/40 p-5">
                {ledgerLoading && ledgerItems.length === 0 ? (
                  <div className="flex items-center justify-center gap-1.5 py-6 text-xs text-stone-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 明细加载中...
                  </div>
                ) : ledgerError && ledgerItems.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-stone-400">
                    明细加载失败
                    <button
                      type="button"
                      onClick={() => void loadLedger()}
                      className="text-brand-primary transition-opacity hover:opacity-70"
                    >
                      重试
                    </button>
                  </div>
                ) : ledgerItems.length === 0 ? (
                  <p className="py-6 text-center text-xs text-stone-400">暂无积分明细</p>
                ) : (
                  <>
                    <div className="space-y-2">
                      {ledgerItems.map((r) => (
                        <div key={r.id} className="flex items-center justify-between gap-3 text-xs">
                          <span className="min-w-0 truncate text-stone-500">
                            {POINT_TYPE_LABELS[r.type] ?? r.type}
                            {r.note &&
                            (r.type === "CONSUME" || r.type === "CHECKIN" || r.type === "ADJUST")
                              ? `（${r.note.slice(0, 20)}）`
                              : ""}
                          </span>
                          <span className="flex shrink-0 items-center gap-3">
                            <span className="text-stone-400">{formatDate(r.createdAt)}</span>
                            <span
                              className={`font-medium ${r.amount >= 0 ? "text-stone-700" : "text-stone-400"}`}
                            >
                              {r.amount >= 0 ? "+" : ""}
                              {r.amount.toLocaleString()}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                    {hasMoreLedger && !loadingMoreLedger && (
                      <button
                        type="button"
                        onClick={() => void loadMoreLedger()}
                        className="mt-3 w-full rounded-full border border-stone-200 py-2 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-800 active:opacity-70"
                      >
                        加载更多
                      </button>
                    )}
                    {loadingMoreLedger && (
                      <div className="flex items-center justify-center gap-1.5 py-3 text-xs text-stone-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载中...
                      </div>
                    )}
                    {!hasMoreLedger && (
                      <p className="pt-3 text-center text-[11px] text-stone-300">已加载全部明细</p>
                    )}
                  </>
                )}
              </div>
            </m.div>
          ) : view === "records" ? (
            <m.div
              key="records"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
            >
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-lg font-medium text-stone-800">
                  我的兑换记录
                  {redemptionTotal > 0 && (
                    <span className="ml-1.5 text-sm font-normal text-stone-400">
                      （{redemptionTotal}）
                    </span>
                  )}
                </h4>
                <button
                  type="button"
                  onClick={() => setView("main")}
                  className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white/40 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-900"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回
                </button>
              </div>

              <div className="mt-4 rounded-xl border border-stone-200/60 bg-white/40 p-5">
                {redemptionsLoading && redemptions.length === 0 ? (
                  <div className="flex items-center justify-center gap-1.5 py-6 text-xs text-stone-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 记录加载中...
                  </div>
                ) : redemptionsError && redemptions.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-xs text-stone-400">
                    记录加载失败
                    <button
                      type="button"
                      onClick={() => void loadRedemptions()}
                      className="text-brand-primary transition-opacity hover:opacity-70"
                    >
                      重试
                    </button>
                  </div>
                ) : redemptions.length === 0 ? (
                  <p className="py-6 text-center text-xs text-stone-400">暂无兑换记录</p>
                ) : (
                  <>
                    {renderRedemptionList(redemptions, "records")}
                    {/* 记录不足一屏时滚动事件不触发，提供按钮兜底 */}
                    {hasMoreRedemptions && !loadingMoreRedemptions && (
                      <button
                        type="button"
                        onClick={() => void loadMoreRedemptions()}
                        className="mt-3 w-full rounded-full border border-stone-200 py-2 text-xs text-stone-500 transition-colors hover:border-stone-300 hover:text-stone-800 active:opacity-70"
                      >
                        加载更多
                      </button>
                    )}
                    {loadingMoreRedemptions && (
                      <div className="flex items-center justify-center gap-1.5 py-3 text-xs text-stone-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载中...
                      </div>
                    )}
                    {!hasMoreRedemptions && (
                      <p className="pt-3 text-center text-[11px] text-stone-300">已加载全部记录</p>
                    )}
                  </>
                )}
              </div>
            </m.div>
          ) : (
            confirmGift && (
              <m.div
                key="redeem"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-lg font-medium text-stone-800">确认兑换</h4>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmGift(null);
                      setShowNewAddress(false);
                      setView("main");
                    }}
                    disabled={redeeming || creatingAddress}
                    className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white/40 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:border-stone-300 hover:bg-white/70 hover:text-stone-900 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    返回
                  </button>
                </div>

                {/* 礼品信息卡 */}
                <div className="mt-4 flex items-center gap-3 rounded-xl border border-stone-200/60 bg-white/60 p-4">
                  {confirmGift.image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={confirmGift.image}
                      alt=""
                      className="h-12 w-12 shrink-0 rounded-lg border border-stone-200/60 object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-stone-800">
                      {confirmGift.name}
                    </p>
                    <p className="mt-0.5 text-xs text-stone-500">
                      消耗{" "}
                      <span className="font-medium text-brand-primary">
                        {confirmGift.cost?.toLocaleString()}
                      </span>{" "}
                      积分
                      <span className="mx-1.5 text-stone-300">·</span>
                      参考价 ¥{confirmGift.priceYuan.toLocaleString()}
                    </p>
                  </div>
                </div>

                {/* 收货地址 */}
                <div className="mt-4">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-stone-600">
                    <MapPin className="h-3.5 w-3.5 text-brand-primary" />
                    收货地址
                    <span className="font-normal text-stone-400">（礼品将寄送至所选地址）</span>
                  </p>

                  {addressesLoading ? (
                    <div className="flex items-center gap-1.5 py-4 text-xs text-stone-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> 地址加载中...
                    </div>
                  ) : !showNewAddress && addresses.length > 0 ? (
                    <div className="mt-2 space-y-2">
                      {addresses.map((a) => {
                        const isSelected = selectedAddressId === a.id;
                        return (
                          <label
                            key={a.id}
                            className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-4 transition-colors ${
                              isSelected
                                ? "border-brand-primary bg-brand-primary/5"
                                : "border-stone-200 hover:border-stone-300"
                            }`}
                          >
                            <input
                              type="radio"
                              name="redeem-address"
                              checked={isSelected}
                              onChange={() => setSelectedAddressId(a.id)}
                              className="mt-0.5 h-3.5 w-3.5 accent-brand-primary"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-stone-800">
                                {a.recipient}
                                <span className="ml-2 font-normal text-stone-400">{a.phone}</span>
                                {a.isDefault && (
                                  <span className="ml-2 rounded-full bg-brand-primary/10 px-1.5 py-0.5 text-[10px] text-brand-primary">
                                    默认
                                  </span>
                                )}
                              </p>
                              <p className="mt-0.5 text-xs leading-relaxed text-stone-500">
                                {a.region} {a.detail}
                              </p>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  ) : showNewAddress ? null : (
                    <p className="mt-2 py-2 text-xs text-stone-400">
                      暂无收货地址，请先填写寄送地址
                    </p>
                  )}

                  {/* 内联新增地址：触发器常驻并暴露 aria-expanded，与「明细」交互语义一致 */}
                  <button
                    type="button"
                    onClick={() => setShowNewAddress((v) => !v)}
                    aria-expanded={showNewAddress}
                    aria-controls="new-redeem-address"
                    className="mt-2 flex items-center gap-1 py-1 text-xs text-brand-primary transition-colors hover:opacity-70 active:opacity-60"
                  >
                    {showNewAddress ? (
                      <>
                        <ChevronDown className="h-3.5 w-3.5 rotate-180 transition-transform duration-200" />
                        取消新增
                      </>
                    ) : (
                      <>
                        <Plus className="h-3.5 w-3.5" />
                        使用新地址
                      </>
                    )}
                  </button>
                  {showNewAddress && (
                    <div
                      id="new-redeem-address"
                      className="mt-2 space-y-3 rounded-xl border border-stone-200 bg-white/50 p-4"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <input
                          type="text"
                          maxLength={20}
                          value={newRecipient}
                          onChange={(e) => setNewRecipient(e.target.value)}
                          placeholder="收货人姓名"
                          className="w-full rounded-xl border border-stone-200 bg-white/70 px-3 py-2.5 text-base text-stone-800 outline-none transition-colors placeholder:text-stone-400 focus:border-brand-primary md:text-sm"
                        />
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={11}
                          value={newPhone}
                          onChange={(e) => setNewPhone(e.target.value.replace(/\D/g, ""))}
                          placeholder="收货手机号"
                          className="w-full rounded-xl border border-stone-200 bg-white/70 px-3 py-2.5 text-base text-stone-800 outline-none transition-colors placeholder:text-stone-400 focus:border-brand-primary md:text-sm"
                        />
                      </div>
                      <input
                        type="text"
                        maxLength={50}
                        value={newRegion}
                        onChange={(e) => setNewRegion(e.target.value)}
                        placeholder="省市区（如：上海市 浦东新区）"
                        className="w-full rounded-xl border border-stone-200 bg-white/70 px-3 py-2.5 text-base text-stone-800 outline-none transition-colors placeholder:text-stone-400 focus:border-brand-primary md:text-sm"
                      />
                      <input
                        type="text"
                        maxLength={120}
                        value={newDetail}
                        onChange={(e) => setNewDetail(e.target.value)}
                        placeholder="详细地址（街道、门牌号等）"
                        className="w-full rounded-xl border border-stone-200 bg-white/70 px-3 py-2.5 text-base text-stone-800 outline-none transition-colors placeholder:text-stone-400 focus:border-brand-primary md:text-sm"
                      />
                    </div>
                  )}
                </div>

                {/* 提交 */}
                <div className="mt-6 flex justify-end">
                  <button
                    type="button"
                    onClick={handleRedeem}
                    disabled={
                      redeeming || creatingAddress || (!showNewAddress && !selectedAddressId)
                    }
                    className="inline-flex items-center justify-center gap-2 rounded-full bg-brand-primary px-8 py-2.5 text-sm text-white transition-colors hover:bg-[#0d3b5c] active:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {redeeming || creatingAddress ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Gift className="h-4 w-4" />
                    )}
                    {redeeming || creatingAddress ? "提交中..." : "确认兑换"}
                  </button>
                </div>
              </m.div>
            )
          )}
        </AnimatePresence>
      </PanelShell>

      {/* 产品详情抽屉：Portal 到 body 并提高层级，覆盖在用户中心弹窗之上；
          商城场景不展示三方购买入口，底部操作区改为「兑换」 */}
      <ProductDrawer
        isOpen={detailGift !== null}
        onClose={() => setDetailGift(null)}
        product={detailGift?.detail ?? null}
        zIndexClassName="z-[10000]"
        brandLinkEnabled={false}
        actionArea={
          detailGift ? (
            <div>
              <div className="mb-4 text-[15px] font-semibold text-brand-charcoal">积分兑换</div>
              <div className="flex items-baseline justify-between gap-3">
                <p className="flex items-baseline gap-1.5">
                  <span className="text-3xl font-light leading-none text-brand-charcoal">
                    {detailGift.cost?.toLocaleString()}
                  </span>
                  <span className="text-xs text-brand-charcoal/50">积分</span>
                </p>
                <span className="shrink-0 text-xs text-brand-charcoal/40">
                  参考价 ¥{detailGift.priceYuan.toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                disabled={!detailGift.affordable || detailGift.stock === 0}
                onClick={() => {
                  const gift = detailGift;
                  setDetailGift(null);
                  openRedeem(gift);
                }}
                className="mt-5 w-full rounded-full bg-brand-charcoal py-3 text-[13px] tracking-[0.06em] text-white transition-opacity hover:opacity-90 active:opacity-80 disabled:cursor-not-allowed disabled:bg-brand-charcoal/10 disabled:text-brand-charcoal/40"
              >
                {detailGift.stock === 0
                  ? "已兑完"
                  : detailGift.affordable
                    ? "立即兑换"
                    : "积分不足"}
              </button>
              <p className="mt-3 text-center text-[11px] leading-relaxed text-brand-charcoal/40">
                兑换后可在「我的兑换记录」中查看履约与发货进度
              </p>
            </div>
          ) : null
        }
      />
    </>
  );
}
