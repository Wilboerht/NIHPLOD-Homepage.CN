"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import {
  Award,
  Ban,
  CheckCircle,
  ChevronRight,
  Coins,
  Copy,
  Gift,
  History,
  Info,
  KeyRound,
  Lock,
  MoreHorizontal,
  ReceiptText,
  Sparkles,
  Trash2,
  User,
  type LucideIcon,
} from "lucide-react";
import {
  Alert,
  DescriptionItem,
  DescriptionList,
  IconButton,
  StatusBadge,
} from "@/components/admin";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import {
  ApprovalRequestDialog,
  type ApprovalInitialValues,
} from "@/components/admin/ApprovalRequestDialog";
import { UserAccountSecurityTools } from "@/components/admin/UserAccountSecurityTools";
import { UserAdvisorPanel } from "@/components/admin/UserAdvisorPanel";
import { UserConsentPanel } from "@/components/admin/UserConsentPanel";
import {
  AddressCorrectionPanel,
  ProfileCorrectionControl,
  RedemptionCorrectionActions,
} from "@/components/admin/UserCorrectionControls";
import { UserAdvisorProfilePanel } from "@/components/admin/users/UserAdvisorProfilePanel";
import { UserDeleteDialog } from "@/components/admin/users/UserDeleteDialog";
import { UserProfileCard } from "@/components/admin/users/UserProfileCard";
import {
  DETAIL_TABS,
  LOGIN_TYPE_LABELS,
  MEMBERSHIP_LEVELS,
  POINT_TYPE_LABELS,
  getIdentityNickname,
  providerLabelMap,
  userStatusDescriptions,
  type AddressItem,
  type DetailTab,
  type LevelChangeItem,
  type LoginAttemptItem,
  type PointLedgerItem,
  type SpentAdjustmentItem,
  type UserDetail,
  type UserDetailPoints,
  type UserStatus,
} from "@/components/admin/users/user-detail-types";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dropdown, type DropdownItem } from "@/components/ui/Dropdown";
import { Empty } from "@/components/ui/Empty";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useSensitiveReveal } from "@/hooks/useSensitiveReveal";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { apiDelete, apiGet, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import type { ApprovalPolicyKey } from "@/lib/admin-approval-policy";
import { getStatusLabel } from "@/lib/admin-status";
import { formatDate as formatDateOnly, formatDateTime, formatPhoneDisplay } from "@/lib/format";
import { LEVEL_THRESHOLDS } from "@/lib/membership";
import { maskAddress, maskIdentifier, maskPhone } from "@/lib/mask-phone";
import { apiConsole } from "@/lib/logger";
import { createClientRequestId } from "@/lib/request-id";
import { SPENT_CHANNEL_LABELS, SPENT_SOURCE_LABELS } from "@/lib/spent-adjustment-meta";
import { cn } from "@/lib/utils";

const formatDate = formatDateTime;
const MEMBERSHIP_LEVEL_ORDER = ["REGULAR", "SILVER", "GOLD", "DIAMOND"] as const;
type MembershipLevelKey = (typeof MEMBERSHIP_LEVEL_ORDER)[number];

/** 最近动态保留短日期，但跨年时补全年份，避免历史记录产生歧义。 */
function formatActivityTime(value: string): string {
  const full = formatDateOnly(value);
  const currentYear = formatDateOnly(new Date()).slice(0, 4);
  return full.startsWith(`${currentYear}/`) ? full.slice(5) : full;
}

/** 账号年龄按自然日展示，避免在概览里出现冗长日期。 */
function formatAccountAge(createdAt: string): string {
  const timestamp = new Date(createdAt).getTime();
  if (Number.isNaN(timestamp)) return "—";
  const days = Math.max(0, Math.floor((Date.now() - timestamp) / 86_400_000));
  if (days < 1) return "今天";
  if (days < 30) return `${days} 天`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月`;
  return `${Math.floor(months / 12)} 年`;
}

function collectWechatUnionIds(detailUser: UserDetail): string[] {
  const values = [
    detailUser.wechatUnionId,
    ...(detailUser.externalIdentities ?? [])
      .filter((identity) => identity.provider.startsWith("wechat"))
      .map((identity) => identity.unionId),
  ].filter((value): value is string => Boolean(value));
  return [...new Set(values)];
}

function getLevelProgress(level: string | null, totalSpent: number | null) {
  const current = MEMBERSHIP_LEVEL_ORDER.includes(level as MembershipLevelKey)
    ? (level as MembershipLevelKey)
    : "REGULAR";
  const currentIndex = MEMBERSHIP_LEVEL_ORDER.indexOf(current);
  const next = MEMBERSHIP_LEVEL_ORDER[currentIndex + 1] ?? null;
  const spent = Math.max(0, totalSpent ?? 0);
  const target = next ? LEVEL_THRESHOLDS[next] : null;
  return {
    current,
    next,
    spent,
    target,
    gap: target == null ? 0 : Math.max(0, target - spent),
    percent: target == null ? 100 : Math.min(100, Math.round((spent / target) * 100)),
  };
}

function DetailSection({
  title,
  meta,
  action,
  children,
  bodyClassName,
  className,
}: {
  title: ReactNode;
  /** 标题右侧的补充说明（总数、最近条数等） */
  meta?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0 space-y-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-x-2">
          <h3 className="shrink-0 text-sm font-semibold text-ink">{title}</h3>
          {meta && <span className="min-w-0 truncate text-xs text-ink-muted">{meta}</span>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
    </section>
  );
}

/** 长列表“查看全部”深链：统一触控区与箭头样式 */
function DetailSectionLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-8 items-center gap-1 rounded-control px-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink max-sm:min-h-11"
    >
      {children}
      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  );
}

/** 资料单元沿用共享 DescriptionItem（标签在上、值在下，无描边矩阵） */
function OverviewMetricCard({
  label,
  value,
  hint,
  onJump,
}: {
  label: string;
  value: ReactNode;
  hint: string;
  onJump: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onJump}
      aria-label={`${label}，${hint}`}
      className="min-w-0 space-y-1 bg-surface p-3 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40"
    >
      <span className="block text-xs text-ink-muted">{label}</span>
      <span className="block truncate font-semibold tabular-nums text-ink">{value}</span>
    </button>
  );
}

function UserDetailLoadingSkeleton() {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-[calc(0.75rem+env(safe-area-inset-top,0px))] lg:flex-row lg:overflow-hidden"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">加载用户详情</span>
      <aside className="flex min-h-0 flex-col gap-3 max-lg:shrink-0 lg:w-[320px] lg:shrink-0">
        <div className="rounded-surface border border-line bg-surface p-4 shadow-popover">
          <div className="flex items-start gap-3 max-lg:pr-12">
            <Skeleton variant="circular" className="h-10 w-10 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-32 max-w-full" />
              <Skeleton className="h-5 w-36" />
            </div>
          </div>
          <div className="mt-4 space-y-3 border-t border-line-subtle pt-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
          <div className="mt-3 space-y-2 border-t border-line-subtle pt-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
      </aside>
      <section className="flex min-h-0 flex-col overflow-hidden rounded-surface border border-line bg-surface shadow-popover max-lg:shrink-0 lg:min-w-0 lg:flex-1">
        <header className="shrink-0 border-b border-line px-4 py-3 pr-12">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-3 h-8 w-full max-w-md lg:hidden" />
        </header>
        <div className="min-h-0 flex-1 overflow-visible p-4 lg:overflow-y-auto">
          <div className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="space-y-2 bg-surface p-3">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-5 w-20" />
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-10 w-full rounded-control" />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

function OverviewFact({
  label,
  children,
  onJump,
}: {
  label: string;
  children: ReactNode;
  onJump?: () => void;
}) {
  const content = (
    <>
      <span className="text-xs text-ink-muted">{label}</span>
      <span className="min-w-0 text-sm font-medium text-ink">{children}</span>
    </>
  );

  if (!onJump) {
    return (
      <div className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">{content}</div>
    );
  }

  return (
    <button
      type="button"
      onClick={onJump}
      className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-left transition-colors hover:text-ink-secondary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
    >
      {content}
    </button>
  );
}

interface UserDetailDrawerProps {
  open: boolean;
  /** 要查看的用户 ID；为空时抽屉关闭 */
  userId: string | null;
  /** 打开时默认展示的分区（用于用户管理页的 ?tab= 深链） */
  initialTab?: DetailTab;
  /** 分区切换回调（用户管理页用于同步 URL） */
  onTabChange?: (tab: DetailTab) => void;
  onClose: () => void;
  /** 用户状态等列表可见字段变化后回调，用于刷新列表 */
  onChanged?: () => void;
  /** 用户删除成功后回调（抽屉会同时关闭） */
  onDeleted?: (userId: string) => void;
}

export function UserDetailDrawer({
  open,
  userId,
  initialTab = "overview",
  onTabChange,
  onClose,
  onChanged,
  onDeleted,
}: UserDetailDrawerProps) {
  const toast = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();

  const runWithStepUp = async <T,>(run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      if (!isTotpRequired(err)) throw err;
      const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
      if (!verified) return null;
      return run();
    }
  };

  const detailUserId = userId;
  const latestDetailUserIdRef = useRef(userId);
  const loadedUserRef = useRef<string | null>(null);
  const takeLatestDetail = useLatestRequest();
  const takeLatestLedger = useLatestRequest();
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailUser, setDetailUser] = useState<UserDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailPoints, setDetailPoints] = useState<UserDetailPoints | null>(null);
  const [detailAddresses, setDetailAddresses] = useState<AddressItem[]>([]);
  const [detailAdjustments, setDetailAdjustments] = useState<SpentAdjustmentItem[]>([]);
  const [detailAdjustmentTotal, setDetailAdjustmentTotal] = useState(0);
  const [detailLevelChanges, setDetailLevelChanges] = useState<LevelChangeItem[]>([]);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTab>("overview");
  const [pendingEventKey, setPendingEventKey] = useState<string | null>(null);
  const [highlightedEventKey, setHighlightedEventKey] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const mainSectionRef = useRef<HTMLElement>(null);
  const ledgerLoadedUserRef = useRef<string | null>(null);
  const [detailLoginAttempts, setDetailLoginAttempts] = useState<LoginAttemptItem[]>([]);
  // 登录历史：仅看失败（在最近返回的数据内前端筛选）
  const [loginFailedOnly, setLoginFailedOnly] = useState(false);

  // 生日修改 / 解锁
  const [birthdayEditOpen, setBirthdayEditOpen] = useState(false);
  const [birthdayInput, setBirthdayInput] = useState("");
  const [birthdaySaving, setBirthdaySaving] = useState(false);

  // 解绑外部身份
  const [identityUnbindTarget, setIdentityUnbindTarget] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [identityUnbinding, setIdentityUnbinding] = useState(false);

  // 重置密码
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [tempPasswordSaved, setTempPasswordSaved] = useState(false);

  // 收货地址：新增表单与账号分区共用同一开关，便于把入口放进分区标题行
  const [addressCreateOpen, setAddressCreateOpen] = useState(false);

  // 权限（导航与按钮按权限点收敛，服务端为最终权威）
  const { can: canAdmin, role } = useAdminPermissions();
  const isOwnerActor = role === "owner";
  const canWriteUsers = canAdmin("users:write");
  const canDeleteUsers = canAdmin("users:delete");
  const canSecurityWrite = canAdmin("users:security:write");
  const canPhoneWrite = canAdmin("users:phone:write");
  const canRequestPhone = canAdmin("users:phone:request");
  const canMergeUsers = canAdmin("users:merge");
  const canFulfillRedemptions = canAdmin("redemptions:fulfill");
  const canAfterSales = canAdmin("redemptions:after-sales");
  const canAdjustPoints = canAdmin("points:adjust");
  const canReadPoints = canAdmin("points:read");
  const canReadRedemptions = canAdmin("redemptions:read");
  const canReadSpent = canAdmin("spent:read");
  const canRevealPhone = canAdmin("users:sensitive:read");
  const canReadAdvisorOverview = canAdmin("advisor:users:read");
  const canReadAdvisorProfile = canAdmin("advisor:profile:read");
  const canReadAdvisorReport = canAdmin("advisor:report:read");
  const canRequestApproval = canAdmin("approvals:request");
  const [approvalTarget, setApprovalTarget] = useState<{
    policyKey: ApprovalPolicyKey;
    values: ApprovalInitialValues;
  } | null>(null);

  const copyText = useCallback(
    async (value: string, label: string) => {
      try {
        await navigator.clipboard.writeText(value);
        toast.success(`${label}已复制`);
      } catch {
        toast.error("复制失败，请手动选择复制");
      }
    },
    [toast]
  );

  /** Tabs 键盘导航：方向键切换，Home/End 跳到首尾 */
  /** 分区切换统一入口：通知宿主同步 URL（支持刷新/分享恢复）并把内容区滚回顶部 */
  const updateDetailTabParam = (tab: DetailTab) => {
    onTabChange?.(tab);
  };

  const goToTab = (tab: DetailTab) => {
    // 复位内容区滚动：桌面是分区面板内部滚动，移动端是抽屉整体滚动
    panelRef.current?.scrollTo({ top: 0 });
    if (!window.matchMedia("(min-width: 1024px)").matches) {
      // 移动端身份卡在内容之前，切区后把分区卡片顶到可视区，避免停在资料卡
      mainSectionRef.current?.scrollIntoView?.({ block: "start" });
    }
    setActiveDetailTab(tab);
    updateDetailTabParam(tab);
  };

  const jumpToOverviewEvent = (tab: DetailTab, key: string) => {
    goToTab(tab);
    setPendingEventKey(key);
  };

  // 分区条在窄屏可横向滚动：确保当前分区（含深链直达）始终可见
  useEffect(() => {
    if (!open || detailLoading) return;
    const list = tabListRef.current;
    const tab = list?.querySelector<HTMLElement>(`[data-detail-tab="${activeDetailTab}"]`);
    if (!list || !tab) return;
    const listRect = list.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    if (tabRect.left < listRect.left) {
      list.scrollLeft -= listRect.left - tabRect.left + 4;
    } else if (tabRect.right > listRect.right) {
      list.scrollLeft += tabRect.right - listRect.right + 4;
    }
  }, [activeDetailTab, detailLoading, open]);

  // 从概览动态跳转后，定位到对应记录并短暂高亮，避免用户再次在长列表里查找。
  useEffect(() => {
    if (!pendingEventKey) return;
    const target = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>("[data-event-key]") ?? []
    ).find((element) => element.dataset.eventKey === pendingEventKey);
    if (!target) {
      setPendingEventKey(null);
      return;
    }
    const frame = requestAnimationFrame(() => {
      target.scrollIntoView({ block: "center" });
      setHighlightedEventKey(pendingEventKey);
      setPendingEventKey(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeDetailTab, pendingEventKey]);

  useEffect(() => {
    if (!highlightedEventKey) return;
    const timer = window.setTimeout(() => setHighlightedEventKey(null), 1800);
    return () => window.clearTimeout(timer);
  }, [highlightedEventKey]);

  const handleDetailTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    tabs: typeof DETAIL_TABS,
    variant: "rail" | "mobile"
  ) => {
    const { key } = event;
    if (
      key !== "ArrowLeft" &&
      key !== "ArrowRight" &&
      key !== "ArrowUp" &&
      key !== "ArrowDown" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const currentIndex = tabs.findIndex((tab) => tab.key === activeDetailTab);
    const nextIndex =
      key === "Home"
        ? 0
        : key === "End"
          ? tabs.length - 1
          : key === "ArrowRight" || key === "ArrowDown"
            ? (currentIndex + 1) % tabs.length
            : (currentIndex - 1 + tabs.length) % tabs.length;
    const nextTab = tabs[nextIndex];
    if (!nextTab) return;
    goToTab(nextTab.key);
    document.getElementById(`detail-tab-${variant}-${nextTab.key}`)?.focus();
  };

  // 积分流水与人工调整
  const [ledgerItems, setLedgerItems] = useState<PointLedgerItem[]>([]);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerReloadToken, setLedgerReloadToken] = useState(0);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustNote, setAdjustNote] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  // 资金操作幂等键：弹窗打开时生成，网络超时/重试复用，避免重复加减积分
  const adjustRequestIdRef = useRef<string | null>(null);
  const openAdjustDialog = () => {
    adjustRequestIdRef.current = createClientRequestId();
    setAdjustOpen(true);
  };
  const initialBirthday = detailUser?.birthday
    ? new Date(detailUser.birthday).toISOString().slice(0, 10)
    : "";
  const isAdjustDirty = adjustOpen && (adjustAmount !== "" || adjustNote !== "");
  const isBirthdayDirty = birthdayEditOpen && birthdayInput !== initialBirthday;
  const { guardClose: guardCloseAdjust } = useUnsavedChanges(isAdjustDirty);
  const { guardClose: guardCloseBirthday } = useUnsavedChanges(isBirthdayDirty);
  const [revealedPhone, setRevealedPhone] = useState("");
  const [revealingPhone, setRevealingPhone] = useState(false);
  const sensitiveDataLoadedRef = useRef(false);
  const suppressHideRefreshRef = useRef(false);
  const refreshDetailRef = useRef<() => void>(() => {});
  const maskSensitiveDetailState = () => {
    const maskOnce = (
      value: string | null | undefined,
      masker: (input: string) => string | null
    ): string | null | undefined => (value && !value.includes("*") ? masker(value) : value);
    setDetailUser((prev) =>
      prev
        ? {
            ...prev,
            phone: maskOnce(prev.phone, maskPhone) ?? null,
            wechatOpenId: maskOnce(prev.wechatOpenId, maskIdentifier) ?? null,
            wechatUnionId: maskOnce(prev.wechatUnionId, maskIdentifier) ?? null,
            externalIdentities: prev.externalIdentities?.map((identity) => ({
              ...identity,
              subjectId: maskOnce(identity.subjectId, maskIdentifier) ?? identity.subjectId,
              unionId: maskOnce(identity.unionId, maskIdentifier) ?? null,
            })),
          }
        : prev
    );
    setDetailAddresses((prev) =>
      prev.map((address) => ({
        ...address,
        recipient: maskOnce(address.recipient, maskIdentifier) ?? address.recipient,
        phone: maskOnce(address.phone, maskPhone) ?? address.phone,
        detail: maskOnce(address.detail, maskAddress) ?? address.detail,
      }))
    );
    setDetailPoints((prev) =>
      prev
        ? {
            ...prev,
            redemptions: prev.redemptions.map((redemption) => ({
              ...redemption,
              recipient: maskOnce(redemption.recipient, maskIdentifier) ?? null,
              phone: maskOnce(redemption.phone, maskPhone) ?? null,
              address: maskOnce(redemption.address, maskAddress) ?? null,
            })),
          }
        : prev
    );
    setDetailAdjustments((prev) =>
      prev.map((adjustment) => ({
        ...adjustment,
        orderNo: maskOnce(adjustment.orderNo, maskIdentifier) ?? adjustment.orderNo,
        reviewNote: adjustment.reviewNote ? "[已脱敏]" : null,
      }))
    );
    setDetailLoginAttempts((prev) =>
      prev.map((attempt) => ({ ...attempt, ipAddress: null, userAgent: null }))
    );
  };
  const {
    revealed: phoneRevealed,
    remainingSeconds: phoneRevealRemaining,
    reveal: markPhoneRevealed,
    hide: hidePhone,
  } = useSensitiveReveal({
    onHide: () => {
      setRevealedPhone("");
      if (sensitiveDataLoadedRef.current) {
        sensitiveDataLoadedRef.current = false;
        maskSensitiveDetailState();
        if (!suppressHideRefreshRef.current) refreshDetailRef.current();
      }
    },
  });
  const hideSensitiveWithoutRefresh = useCallback(() => {
    suppressHideRefreshRef.current = true;
    hidePhone();
    suppressHideRefreshRef.current = false;
  }, [hidePhone]);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusTarget, setStatusTarget] = useState<{ id: string; status: UserStatus } | null>(null);
  const [statusReason, setStatusReason] = useState("");
  const [identityUnbindReason, setIdentityUnbindReason] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const fetchLedger = useCallback(
    async (userId: string, targetPage: number) => {
      const isLatest = takeLatestLedger();
      setLedgerLoading(true);
      try {
        const data = await apiGet<{
          available: number;
          items: PointLedgerItem[];
          pagination: { total: number; totalPages: number };
        }>(`/api/admin/users/${userId}/points`, { page: targetPage, pageSize: 10 });
        if (!isLatest()) return;
        setLedgerItems(data.items);
        setLedgerPage(targetPage);
        setLedgerTotal(data.pagination.total);
        // 余额以流水接口物化结果为准（含过期处理）
        setDetailPoints((prev) => (prev ? { ...prev, available: data.available } : prev));
      } catch {
        if (isLatest()) {
          // 失败时清空缓存标记，下次进入积分分区可自动重试
          ledgerLoadedUserRef.current = null;
          toast.error("加载积分流水失败");
        }
      } finally {
        if (isLatest()) setLedgerLoading(false);
      }
    },
    [takeLatestLedger, toast]
  );

  // 首次进入积分分区时加载流水；同一用户切换分区回来时复用已加载结果。
  useEffect(() => {
    if (activeDetailTab !== "assets" || !detailUserId) return;
    if (ledgerLoadedUserRef.current === detailUserId) return;
    ledgerLoadedUserRef.current = detailUserId;
    deferInEffect(() => fetchLedger(detailUserId, 1));
  }, [activeDetailTab, detailUserId, fetchLedger, ledgerReloadToken]);

  const resetDetailState = () => {
    setDetailUser(null);
    setDetailError("");
    setDetailLoading(true);
    setDetailPoints(null);
    setDetailAddresses([]);
    setDetailAdjustments([]);
    setDetailAdjustmentTotal(0);
    setDetailLevelChanges([]);
    setDetailLoginAttempts([]);
    setRevealedPhone("");
    setAddressCreateOpen(false);
    setStatusTarget(null);
    setStatusReason("");
    setIdentityUnbindTarget(null);
    setIdentityUnbindReason("");
    setAdjustOpen(false);
    setAdjustAmount("");
    setAdjustNote("");
    adjustRequestIdRef.current = null;
    setBirthdayEditOpen(false);
    setBirthdayInput("");
    setResetPasswordOpen(false);
    setTempPassword(null);
    setTempPasswordSaved(false);
    setApprovalTarget(null);
    setDeleteTarget(null);
    hideSensitiveWithoutRefresh();
  };

  type DetailPayload = {
    user: UserDetail;
    points: UserDetailPoints;
    addresses: AddressItem[];
    spentAdjustments: { items: SpentAdjustmentItem[]; total: number };
    levelChanges: LevelChangeItem[];
    loginAttempts: LoginAttemptItem[];
  };

  const applyDetailPayload = (data: DetailPayload) => {
    setDetailUser(data.user);
    setDetailPoints(data.points);
    setDetailAddresses(data.addresses);
    setDetailAdjustments(data.spentAdjustments.items);
    setDetailAdjustmentTotal(data.spentAdjustments.total);
    setDetailLevelChanges(data.levelChanges ?? []);
    setDetailLoginAttempts(data.loginAttempts ?? []);
  };

  const loadDetail = async (
    id: string,
    options: { preserveTab?: boolean; silent?: boolean } = {}
  ) => {
    const isLatest = takeLatestDetail();
    if (!options.silent) setDetailLoading(true);
    // 流水缓存与新用户/刷新后的余额保持同步（静默脱敏刷新不重置流水）
    if (!options.silent) {
      ledgerLoadedUserRef.current = null;
      setLedgerItems([]);
      setLedgerPage(1);
      setLedgerTotal(0);
      setLedgerReloadToken((token) => token + 1);
    }
    if (!options.preserveTab) {
      resetDetailState();
      setActiveDetailTab(initialTab);
      setLoginFailedOnly(false);
    }
    try {
      const data = await apiGet<DetailPayload>(`/api/admin/users/${id}`);
      if (!isLatest()) return;
      sensitiveDataLoadedRef.current = false;
      applyDetailPayload(data);
    } catch (err) {
      if (!isLatest()) return;
      if (!options.preserveTab) {
        setDetailError(err instanceof ApiError ? err.message : "加载失败，请稍后重试");
      }
      apiConsole.error("获取用户详情失败:", err);
    } finally {
      if (!options.silent && isLatest()) setDetailLoading(false);
    }
  };

  const refreshDetail = () => {
    if (!detailUserId) return;
    if (phoneRevealed || revealedPhone || sensitiveDataLoadedRef.current) {
      setRevealedPhone("");
      maskSensitiveDetailState();
      sensitiveDataLoadedRef.current = false;
      hideSensitiveWithoutRefresh();
    }
    void loadDetail(detailUserId, { preserveTab: true, silent: true });
  };
  // 保持给 useSensitiveReveal.onHide 的回调引用最新，不在 render 期间写 ref
  useEffect(() => {
    refreshDetailRef.current = refreshDetail;
  });
  const handleDetailChanged = () => {
    refreshDetail();
    onChanged?.();
  };

  // 记录最新用户 ID 供 reveal 异步结果校验，避免在 render 中写 ref
  useEffect(() => {
    latestDetailUserIdRef.current = userId;
  }, [userId]);

  // 打开或切换用户时加载详情；关闭后仅清理已加载标记，
  // 数据保留到退场动画结束（onExitComplete）再重置，避免抽屉滑出时闪骨架。
  useEffect(() => {
    if (!open) {
      loadedUserRef.current = null;
      return;
    }
    if (!userId) return;
    if (loadedUserRef.current === userId) return;
    loadedUserRef.current = userId;
    void loadDetail(userId);
    // loadDetail / resetDetailState 读取的是同一组最新状态；仅以打开的用户变化为触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, userId]);

  const closeAdjustModal = () => {
    adjustRequestIdRef.current = null;
    setAdjustOpen(false);
    setAdjustAmount("");
    setAdjustNote("");
  };

  const handleAdjustPoints = async () => {
    if (!detailUser) return;
    const amount = Number(adjustAmount);
    if (!Number.isInteger(amount) || amount === 0) {
      toast.error("请输入非零整数分值");
      return;
    }
    if (adjustNote.trim().length < 2) {
      toast.error("请填写调整原因（至少 2 个字）");
      return;
    }

    setAdjusting(true);
    try {
      // 复用弹窗打开时生成的幂等键；兼容旧状态/直接调用时兜底生成
      if (!adjustRequestIdRef.current) {
        adjustRequestIdRef.current = createClientRequestId();
      }
      const requestId = adjustRequestIdRef.current;

      const submit = (totpCode?: string) =>
        apiPost<{ duplicated: boolean; available: number | null; amount: number }>(
          `/api/admin/users/${detailUser.id}/points`,
          {
            amount,
            note: adjustNote.trim(),
            requestId,
            totpCode,
          }
        );

      let data: { duplicated: boolean; available: number | null; amount: number };
      try {
        data = await submit();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        data = await submit();
      }

      if (data.duplicated) {
        toast.success("该调整请求已处理过，未重复加减积分；请以最新流水为准");
      } else {
        toast.success(
          amount > 0 ? `已为该用户增加 ${amount} 积分` : `已为该用户扣减 ${-amount} 积分`
        );
      }
      adjustRequestIdRef.current = null;
      setAdjustOpen(false);
      setAdjustAmount("");
      setAdjustNote("");
      await fetchLedger(detailUser.id, 1);
    } catch (err) {
      // 保留 requestId：网络超时后重试仍会命中同一幂等键
      toast.error(err instanceof ApiError ? err.message : "积分调整失败");
    } finally {
      setAdjusting(false);
    }
  };

  /** 保存生日（管理员代改，YYYY-MM-DD；空字符串表示清除并解锁） */
  const handleSaveBirthday = async () => {
    if (!detailUser) return;
    setBirthdaySaving(true);
    try {
      const data = await runWithStepUp(() =>
        apiPatch<{ user: { birthday: string | null; birthdayLocked: boolean } }>(
          `/api/admin/users/${detailUser.id}`,
          { birthday: birthdayInput === "" ? null : birthdayInput }
        )
      );
      if (data === null) return;
      toast.success(birthdayInput === "" ? "已清除生日并解锁" : "生日已更新");
      setDetailUser((prev) =>
        prev
          ? {
              ...prev,
              birthday: data.user?.birthday ?? (birthdayInput === "" ? null : birthdayInput),
              birthdayLocked: data.user?.birthdayLocked ?? birthdayInput !== "",
            }
          : prev
      );
      setBirthdayEditOpen(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "生日更新失败");
    } finally {
      setBirthdaySaving(false);
    }
  };

  /** 解锁生日（保留生日值，允许用户自助修改） */
  const handleUnlockBirthday = async () => {
    if (!detailUser) return;
    setBirthdaySaving(true);
    try {
      const result = await runWithStepUp(() =>
        apiPatch(`/api/admin/users/${detailUser.id}`, { unlockBirthday: true })
      );
      if (result === null) return;
      toast.success("已解锁生日，用户可自助修改");
      setDetailUser((prev) => (prev ? { ...prev, birthdayLocked: false } : prev));
      setBirthdayEditOpen(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "解锁失败");
    } finally {
      setBirthdaySaving(false);
    }
  };

  /** 解绑外部身份 */
  const confirmIdentityUnbind = async () => {
    if (!detailUser || !identityUnbindTarget || identityUnbindReason.trim().length < 2) return;
    setIdentityUnbinding(true);
    try {
      const result = await runWithStepUp(() =>
        apiDelete(`/api/admin/users/${detailUser.id}/identities/${identityUnbindTarget.id}`, {
          reason: identityUnbindReason.trim(),
        })
      );
      if (result === null) return;
      toast.success("已解绑该外部身份");
      setDetailUser((prev) =>
        prev
          ? {
              ...prev,
              externalIdentities: (prev.externalIdentities ?? []).filter(
                (i) => i.id !== identityUnbindTarget.id
              ),
            }
          : prev
      );
      setIdentityUnbindTarget(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "解绑失败");
    } finally {
      setIdentityUnbinding(false);
    }
  };

  /** 重置用户密码（生成一次性临时密码，需二次验证） */
  const confirmResetPassword = async () => {
    if (!detailUser) return;
    setResetPasswordLoading(true);
    try {
      const submit = (totpCode?: string) =>
        apiPost<{ tempPassword: string }>(`/api/admin/users/${detailUser.id}/reset-password`, {
          totpCode,
        });

      let data: { tempPassword: string };
      try {
        data = await submit();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        data = await submit();
      }

      setResetPasswordOpen(false);
      setTempPasswordSaved(false);
      setTempPassword(data.tempPassword);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "重置密码失败");
    } finally {
      setResetPasswordLoading(false);
    }
  };
  const updateUserStatus = (userId: string, status: UserStatus) => {
    setStatusTarget({ id: userId, status });
    setStatusReason("");
  };

  /** 关闭详情抽屉：敏感信息随关闭一并清理 */
  const closeDetailDrawer = () => {
    hideSensitiveWithoutRefresh();
    onClose();
  };

  const requestDeleteUser = (id: string, label: string) => {
    setDeleteTarget({ id, label });
  };

  const confirmStatusChange = async () => {
    if (!statusTarget || statusReason.trim().length < 2) return;
    const { id, status } = statusTarget;
    setStatusLoading(true);
    try {
      const result = await runWithStepUp(() =>
        apiPatch<{ user?: { status?: UserStatus } }>(`/api/admin/users/${id}`, {
          status,
          reason: statusReason.trim(),
        })
      );
      if (result === null) return;
      // 服务端 CAS 冲突时会返回最新真实状态，不能继续提示请求状态。
      const actualStatus = result?.user?.status ?? status;
      const actualLabel = getStatusLabel("userStatus", actualStatus);
      if (actualStatus === status) {
        toast.success(`已设置用户状态为「${actualLabel}」`);
      } else {
        toast.info(`状态已变化，当前实际状态为「${actualLabel}」`);
      }
      setStatusTarget(null);
      onChanged?.();
      if (detailUser?.id === id) {
        setDetailUser((prev) => (prev ? { ...prev, status: actualStatus } : prev));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "状态修改失败");
    } finally {
      setStatusLoading(false);
    }
  };
  /**
   * 显示完整敏感信息（敏感操作，服务端写审计日志）。
   * 通过 reveal=1 重新拉取完整详情，确保地址/收货信息纠错表单不会用脱敏值回填。
   */
  const revealPhone = async () => {
    if (!detailUser || phoneRevealed) return;
    const targetUserId = detailUser.id;
    const isLatest = takeLatestDetail();
    setRevealingPhone(true);
    try {
      const data = await runWithStepUp(() =>
        apiGet<DetailPayload>(`/api/admin/users/${targetUserId}?reveal=1`)
      );
      // 取消 TOTP、切换用户或已有更新的详情请求时丢弃结果，避免把旧用户完整 PII 覆盖到新用户抽屉
      if (data === null || !isLatest() || latestDetailUserIdRef.current !== targetUserId) {
        return;
      }
      sensitiveDataLoadedRef.current = true;
      applyDetailPayload(data);
      setRevealedPhone(data.user.phone ?? "");
      markPhoneRevealed();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "获取完整信息失败");
    } finally {
      setRevealingPhone(false);
    }
  };

  const visibleDetailTabs = DETAIL_TABS.filter((tab) => {
    if (tab.key === "advisor") return canReadAdvisorOverview;
    if (tab.key === "advisor-profile") return canReadAdvisorProfile;
    return true;
  });

  const detailMoreItems: DropdownItem[] = [];
  if (detailUser && detailUser.status !== "DELETED") {
    if (isOwnerActor && canWriteUsers && detailUser.status !== "SUSPENDED") {
      detailMoreItems.push({
        label: "冻结账号",
        icon: <Lock className="h-3.5 w-3.5" />,
        onClick: () => updateUserStatus(detailUser.id, "SUSPENDED"),
      });
    }
    if (isOwnerActor && canWriteUsers && detailUser.status !== "BANNED") {
      detailMoreItems.push({
        label: "封禁账号",
        icon: <Ban className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () => updateUserStatus(detailUser.id, "BANNED"),
      });
    }
    if (isOwnerActor && canDeleteUsers) {
      detailMoreItems.push(
        { divider: true },
        {
          label: "删除用户",
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          onClick: () =>
            requestDeleteUser(
              detailUser.id,
              detailUser.nickname || detailUser.phone || detailUser.id
            ),
        }
      );
    }
    if (!isOwnerActor && canRequestApproval) {
      const approvalItems: DropdownItem[] = [];
      if (detailUser.status !== "ACTIVE") {
        approvalItems.push({
          label: "申请恢复正常",
          icon: <CheckCircle className="h-3.5 w-3.5" />,
          onClick: () =>
            setApprovalTarget({
              policyKey: "user.status",
              values: { userId: detailUser.id, status: "ACTIVE" },
            }),
        });
      }
      approvalItems.push({
        label: "申请调整积分",
        icon: <Sparkles className="h-3.5 w-3.5" />,
        onClick: () =>
          setApprovalTarget({
            policyKey: "points.adjust",
            values: { userId: detailUser.id },
          }),
      });
      if (detailUser.status !== "SUSPENDED") {
        approvalItems.push({
          label: "申请冻结账号",
          icon: <Lock className="h-3.5 w-3.5" />,
          onClick: () =>
            setApprovalTarget({
              policyKey: "user.status",
              values: { userId: detailUser.id, status: "SUSPENDED" },
            }),
        });
      }
      if (detailUser.status !== "BANNED") {
        approvalItems.push({
          label: "申请封禁账号",
          icon: <Ban className="h-3.5 w-3.5" />,
          danger: true,
          onClick: () =>
            setApprovalTarget({
              policyKey: "user.status",
              values: { userId: detailUser.id, status: "BANNED" },
            }),
        });
      }
      approvalItems.push({
        label: "申请删除用户",
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onClick: () =>
          setApprovalTarget({
            policyKey: "user.delete",
            values: { userId: detailUser.id },
          }),
      });
      if (approvalItems.length > 0) {
        detailMoreItems.push({ divider: true }, ...approvalItems);
      }
    }
  }
  // 用于深链到积分/兑换/消费列表的用户标识（优先昵称，其次未脱敏手机号）
  const userSearchKey =
    detailUser?.nickname?.trim() ||
    (detailUser?.phone && !detailUser.phone.includes("*") ? detailUser.phone : "");

  const canRestoreDetailUser =
    Boolean(detailUser) &&
    isOwnerActor &&
    canWriteUsers &&
    detailUser!.status !== "ACTIVE" &&
    detailUser!.status !== "DELETED";

  // 高频操作常驻侧栏身份卡；冻结/封禁/删除与审批等低频操作收进“更多”
  const canResetPassword = canSecurityWrite && isOwnerActor;
  const hasDetailActions =
    Boolean(detailUser) &&
    detailUser!.status !== "DELETED" &&
    (canAdjustPoints || canResetPassword || canRestoreDetailUser || detailMoreItems.length > 0);

  const hasSecondaryActions = canResetPassword || detailMoreItems.length > 0;
  const secondaryActionColumns =
    canResetPassword && detailMoreItems.length > 0 ? "grid-cols-2" : "grid-cols-1";
  const detailActions = hasDetailActions ? (
    <div className="space-y-2">
      {canAdjustPoints && (
        <Button
          size="sm"
          variant="outline"
          className="w-full"
          leftIcon={<Coins className="h-4 w-4" />}
          onClick={openAdjustDialog}
        >
          调整积分
        </Button>
      )}
      {hasSecondaryActions && (
        <div className={cn("grid gap-2", secondaryActionColumns)}>
          {canSecurityWrite && isOwnerActor && (
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              leftIcon={<KeyRound className="h-4 w-4" />}
              onClick={() => setResetPasswordOpen(true)}
            >
              重置密码
            </Button>
          )}
          {detailMoreItems.length > 0 && (
            <Dropdown
              trigger={
                <span className="inline-flex h-8 w-full items-center justify-center gap-2 rounded-control border border-line-strong bg-surface px-2 text-sm font-medium text-ink/80 transition-colors hover:bg-surface-muted max-sm:min-h-11">
                  更多操作
                  <MoreHorizontal className="h-4 w-4" />
                </span>
              }
              triggerAriaLabel="更多操作"
              triggerClassName="w-full"
              side="top"
              items={detailMoreItems}
            />
          )}
        </div>
      )}
      {canRestoreDetailUser && (
        <Button
          size="sm"
          variant="outline"
          className="w-full"
          leftIcon={<CheckCircle className="h-4 w-4" />}
          disabled={statusLoading}
          onClick={() => updateUserStatus(detailUser!.id, "ACTIVE")}
        >
          恢复正常
        </Button>
      )}
    </div>
  ) : undefined;

  const activeTabMeta = visibleDetailTabs.find((tab) => tab.key === activeDetailTab);
  const levelProgress = detailUser
    ? getLevelProgress(detailUser.membershipLevel, detailUser.totalSpent)
    : null;

  const renderDetailTab = (tab: (typeof DETAIL_TABS)[number], variant: "rail" | "mobile") => {
    const Icon = tab.icon;
    const active = activeDetailTab === tab.key;
    return (
      <button
        key={tab.key}
        type="button"
        role="tab"
        id={`detail-tab-${variant}-${tab.key}`}
        data-detail-tab={tab.key}
        aria-controls={active ? `detail-panel-${tab.key}` : undefined}
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        onClick={() => goToTab(tab.key)}
        onKeyDown={(event) => handleDetailTabKeyDown(event, visibleDetailTabs, variant)}
        className={cn(
          "flex h-8 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap rounded-control px-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40",
          variant === "rail" && "w-full justify-start",
          active
            ? "bg-surface-muted font-medium text-ink"
            : "text-ink-muted hover:bg-surface-subtle hover:text-ink"
        )}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate">{tab.label}</span>
      </button>
    );
  };

  const detailNavigation = (
    <div className="mt-3 hidden border-t border-line-subtle pt-3 lg:block">
      <div
        role="tablist"
        aria-label="用户详情分区"
        aria-orientation="vertical"
        className="flex flex-col gap-0.5"
      >
        {visibleDetailTabs.map((tab) => renderDetailTab(tab, "rail"))}
      </div>
    </div>
  );

  const overviewEvents: {
    key: string;
    at: string;
    title: string;
    meta: string;
    icon: LucideIcon;
    tab: DetailTab;
  }[] = [
    ...detailAdjustments.map((item) => ({
      key: `spent:${item.id}`,
      at: item.createdAt,
      title:
        `消费申报 ${item.amountClaimed != null ? `¥${item.amountClaimed.toLocaleString()}` : ""}`.trim(),
      meta:
        getStatusLabel("spentApplication", item.status) +
        (item.channel ? ` · ${item.channel}` : ""),
      icon: ReceiptText,
      tab: "growth" as const,
    })),
    ...(detailPoints?.redemptions ?? []).map((item) => ({
      key: `redemption:${item.id}`,
      at: item.createdAt,
      title: `兑换 ${item.productName}`,
      meta: `${item.points.toLocaleString()} 积分 · ${getStatusLabel("redemption", item.status)}`,
      icon: Gift,
      tab: "assets" as const,
    })),
    ...detailLevelChanges.map((item) => ({
      key: `level:${item.id}`,
      at: item.createdAt,
      title: `等级 ${getStatusLabel("membershipLevel", item.fromLevel)} → ${getStatusLabel(
        "membershipLevel",
        item.toLevel
      )}`,
      meta: item.note || "等级变更",
      icon: Award,
      tab: "growth" as const,
    })),
    ...detailLoginAttempts.map((item) => ({
      key: `login:${item.id}`,
      at: item.createdAt,
      title: item.success ? "登录成功" : "登录失败",
      meta: `${LOGIN_TYPE_LABELS[item.type] ?? item.type}${item.ipAddress ? ` · ${item.ipAddress}` : ""}`,
      icon: History,
      tab: "account" as const,
    })),
  ]
    .filter((item) => !Number.isNaN(new Date(item.at).getTime()))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, 6);

  const wechatUnionIds = detailUser ? collectWechatUnionIds(detailUser) : [];

  return (
    <>
      {/* 用户详情抽屉（对齐 Co-data Sheet：透明内容区 + 独立悬浮卡片） */}
      <Modal
        open={open}
        onClose={closeDetailDrawer}
        ariaLabel="用户详情"
        variant="drawer"
        drawerStyle="sheet"
        onExitComplete={resetDetailState}
      >
        {detailLoading ? (
          <UserDetailLoadingSkeleton />
        ) : !detailUser ? (
          <div className="m-3 mb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] mt-[calc(0.75rem+env(safe-area-inset-top,0px))] flex min-h-0 flex-1 flex-col overflow-hidden rounded-surface border border-line bg-surface shadow-popover">
            <div className="shrink-0 border-b border-line px-4 py-4 pr-12">
              <h2 className="text-base font-medium leading-snug text-ink">用户详情</h2>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
              <Empty
                icon={<User className="h-8 w-8 text-ink-muted" />}
                title="无法加载用户详情"
                description={detailError || "用户不存在或已被删除"}
                className="py-10"
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {detailUserId && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void loadDetail(detailUserId)}
                      >
                        重试
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={closeDetailDrawer}>
                      关闭
                    </Button>
                  </div>
                }
              />
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-[calc(0.75rem+env(safe-area-inset-top,0px))] lg:flex-row lg:overflow-hidden">
            <aside className="flex min-h-0 flex-col gap-3 max-lg:shrink-0 lg:w-[320px] lg:shrink-0">
              <UserProfileCard
                user={detailUser}
                canRevealPhone={canRevealPhone}
                revealedPhone={revealedPhone}
                phoneRevealed={phoneRevealed}
                revealingPhone={revealingPhone}
                phoneRevealRemaining={phoneRevealRemaining}
                onRevealPhone={() => void revealPhone()}
                onHidePhone={hidePhone}
                onCopyId={() => void copyText(detailUser.id, "用户 ID")}
                onCopyPhone={() => void copyText(revealedPhone || detailUser.phone || "", "手机号")}
                actions={detailActions}
                navigation={detailNavigation}
              />
            </aside>

            <section
              ref={mainSectionRef}
              className="flex min-h-0 flex-col rounded-surface border border-line bg-surface shadow-popover max-lg:shrink-0 max-lg:overflow-visible lg:min-w-0 lg:flex-1 lg:overflow-hidden"
            >
              <header className="shrink-0 border-b border-line px-4 py-3 pr-12 max-lg:sticky max-lg:top-0 max-lg:z-10 max-lg:bg-surface">
                <h2 className="hidden text-base font-medium leading-snug text-ink lg:block">
                  {activeTabMeta?.label ?? "用户详情"}
                </h2>
                <div
                  ref={tabListRef}
                  role="tablist"
                  aria-label="用户详情分区"
                  aria-orientation="horizontal"
                  className="flex gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden"
                >
                  {visibleDetailTabs.map((tab) => renderDetailTab(tab, "mobile"))}
                </div>
              </header>

              <div
                role="tabpanel"
                ref={panelRef}
                id={`detail-panel-${activeDetailTab}`}
                aria-label={`${activeTabMeta?.label ?? "用户详情"}内容`}
                className="min-h-0 flex-1 overflow-visible overscroll-contain p-4 lg:overflow-y-auto"
              >
                {/* 概览 */}
                {activeDetailTab === "overview" && (
                  <div className="space-y-4">
                    {/* 对齐 Co-data 达人详情：四格分隔指标条，无独立卡片 */}
                    <div className="grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
                      <OverviewMetricCard
                        label="累计消费"
                        value={`¥${(detailUser.totalSpent ?? 0).toLocaleString()}`}
                        hint="查看消费与成长"
                        onJump={() => goToTab("growth")}
                      />
                      <OverviewMetricCard
                        label="可用积分"
                        value={detailPoints ? detailPoints.available.toLocaleString() : "—"}
                        hint="查看积分与兑换"
                        onJump={() => goToTab("assets")}
                      />
                      <OverviewMetricCard
                        label="累计兑换"
                        value={
                          detailPoints ? `${detailPoints.redemptionTotal.toLocaleString()} 次` : "—"
                        }
                        hint="查看兑换记录"
                        onJump={() => goToTab("assets")}
                      />
                      <OverviewMetricCard
                        label="账号年龄"
                        value={formatAccountAge(detailUser.createdAt)}
                        hint="查看账户资料"
                        onJump={() => goToTab("account")}
                      />
                    </div>

                    {/* 对齐 Co-data 跟进人条：窄屏纵向堆叠，避免标签和值拆行后失去分组 */}
                    <div className="flex flex-col gap-2 border border-line bg-surface-subtle px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                      <OverviewFact label="最后登录" onJump={() => goToTab("account")}>
                        {detailLoginAttempts.find((attempt) => attempt.success)
                          ? formatDate(
                              detailLoginAttempts.find((attempt) => attempt.success)!.createdAt
                            )
                          : "—"}
                      </OverviewFact>
                      <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
                      <OverviewFact label="注销申请">
                        {detailUser.accountDeletion
                          ? `${getStatusLabel(
                              "accountDeletion",
                              detailUser.accountDeletion.status
                            )} · ${formatDate(detailUser.accountDeletion.requestedAt)}`
                          : "无"}
                      </OverviewFact>
                    </div>

                    <DetailSection
                      title="最近动态"
                      meta={
                        overviewEvents.length > 0 ? `最近 ${overviewEvents.length} 条` : undefined
                      }
                    >
                      {overviewEvents.length === 0 ? (
                        <Empty
                          variant="plain"
                          title="暂无动态"
                          description="消费、兑换、等级和登录记录会汇总在这里"
                          className="py-8"
                        />
                      ) : (
                        <div className="divide-y divide-line-subtle">
                          {overviewEvents.map((event) => {
                            const Icon = event.icon;
                            return (
                              <button
                                key={event.key}
                                type="button"
                                onClick={() => jumpToOverviewEvent(event.tab, event.key)}
                                className="flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40"
                              >
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                                  <Icon className="h-4 w-4" aria-hidden="true" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm text-ink">
                                    {event.title}
                                  </span>
                                  <span className="mt-0.5 block truncate text-xs text-ink-muted">
                                    {event.meta}
                                  </span>
                                </span>
                                <time
                                  dateTime={event.at}
                                  className="w-20 shrink-0 text-right text-xs tabular-nums text-ink-muted"
                                  title={formatDate(event.at)}
                                >
                                  {formatActivityTime(event.at)}
                                </time>
                                <ChevronRight
                                  className="h-3.5 w-3.5 shrink-0 text-ink-faint"
                                  aria-hidden="true"
                                />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </DetailSection>
                  </div>
                )}

                {/* 账户：资料、绑定、安全、授权与登录 */}
                {activeDetailTab === "account" && (
                  <div className="space-y-4">
                    <DetailSection
                      title="账号资料"
                      action={
                        canWriteUsers && detailUser.status !== "DELETED" ? (
                          <ProfileCorrectionControl
                            user={detailUser}
                            runWithStepUp={runWithStepUp}
                            onChanged={handleDetailChanged}
                          />
                        ) : undefined
                      }
                    >
                      <DescriptionList columns={2} density="compact">
                        <DescriptionItem label="性别">
                          {detailUser.gender === "male"
                            ? "男"
                            : detailUser.gender === "female"
                              ? "女"
                              : "未设置"}
                        </DescriptionItem>
                        <DescriptionItem label="生日">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>
                              {detailUser.birthday
                                ? new Date(detailUser.birthday).toLocaleDateString("zh-CN", {
                                    timeZone: "UTC",
                                  })
                                : "未设置"}
                            </span>
                            {detailUser.birthdayLocked && <Badge variant="secondary">已锁定</Badge>}
                            {canWriteUsers && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-auto px-1.5 py-0.5 text-xs"
                                onClick={() => {
                                  setBirthdayInput(
                                    detailUser.birthday
                                      ? new Date(detailUser.birthday).toISOString().slice(0, 10)
                                      : ""
                                  );
                                  setBirthdayEditOpen(true);
                                }}
                              >
                                修改
                              </Button>
                            )}
                          </div>
                        </DescriptionItem>
                        <DescriptionItem label="注册时间">
                          {formatDate(detailUser.createdAt)}
                        </DescriptionItem>
                        <DescriptionItem label="最后更新">
                          {formatDate(detailUser.updatedAt)}
                        </DescriptionItem>
                        <DescriptionItem label="微信 UnionID" span={2}>
                          {wechatUnionIds.length > 0 ? (
                            <div className="space-y-1.5">
                              {wechatUnionIds.map((unionId) => (
                                <div key={unionId} className="flex min-w-0 items-center gap-1.5">
                                  <code
                                    className="min-w-0 truncate font-mono text-xs text-ink-secondary"
                                    title={unionId}
                                  >
                                    {unionId}
                                  </code>
                                  {!unionId.includes("*") && (
                                    <Tooltip content="复制 UnionID" side="top">
                                      <IconButton
                                        label="复制微信 UnionID"
                                        onClick={() => void copyText(unionId, "微信 UnionID")}
                                      >
                                        <Copy className="h-3.5 w-3.5" />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                </div>
                              ))}
                              {wechatUnionIds.length > 1 && (
                                <p className="flex items-start gap-1.5 text-xs text-status-warning-strong">
                                  <Info
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  存在多个不同 UnionID，请核对绑定来源
                                </p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <span className="text-ink-muted">未获取</span>
                              <p className="text-xs leading-5 text-ink-muted">
                                小程序需绑定微信开放平台账号后重新登录，微信才会返回
                                UnionID，系统会在登录时自动回填。
                              </p>
                            </div>
                          )}
                        </DescriptionItem>
                      </DescriptionList>
                    </DetailSection>

                    <DetailSection
                      title="第三方平台绑定"
                      meta={
                        detailUser.externalIdentities && detailUser.externalIdentities.length > 0
                          ? `${detailUser.externalIdentities.length} 个`
                          : undefined
                      }
                    >
                      {detailUser.externalIdentities && detailUser.externalIdentities.length > 0 ? (
                        <div className="divide-y divide-line border-y border-line">
                          {detailUser.externalIdentities.map((identity) => {
                            // 小程序渠道无昵称快照：优先显示来源小程序名称（新数据），
                            // 其次平台昵称快照（网页扫码绑定）
                            const identityLabel =
                              identity.clientName || getIdentityNickname(identity.metadata);
                            return (
                              <div key={identity.id} className="py-3">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                      <Badge variant="outline">
                                        {providerLabelMap[identity.provider] || identity.provider}
                                      </Badge>
                                      {identityLabel && (
                                        <span className="min-w-0 truncate text-sm font-medium text-ink">
                                          {identityLabel}
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-1 text-xs text-ink-muted">
                                      绑定于 {formatDate(identity.createdAt)}
                                    </p>
                                  </div>
                                  {canWriteUsers && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="shrink-0 text-status-danger-fg"
                                      onClick={() =>
                                        setIdentityUnbindTarget({
                                          id: identity.id,
                                          label:
                                            providerLabelMap[identity.provider] ||
                                            identity.provider,
                                        })
                                      }
                                    >
                                      解绑
                                    </Button>
                                  )}
                                </div>
                                <div className="mt-2 flex min-h-8 min-w-0 items-center gap-1 rounded-control bg-surface-subtle px-2 py-1">
                                  {/* OpenID：无 users:sensitive:read 时由服务端脱敏，明文仅见于敏感权限 */}
                                  <code
                                    className="min-w-0 flex-1 truncate font-mono text-xs text-ink-muted"
                                    title={`OpenID: ${identity.subjectId}`}
                                  >
                                    {identity.subjectId}
                                  </code>
                                  {!identity.subjectId.includes("*") && (
                                    <Tooltip content="复制 OpenID" side="top">
                                      <IconButton
                                        label="复制 OpenID"
                                        onClick={() => void copyText(identity.subjectId, "OpenID")}
                                      >
                                        <Copy className="h-3.5 w-3.5" />
                                      </IconButton>
                                    </Tooltip>
                                  )}
                                </div>
                                {identity.unionId ? (
                                  <div className="mt-1.5 flex min-h-8 min-w-0 items-center gap-1 rounded-control bg-surface-subtle px-2 py-1">
                                    <code
                                      className="min-w-0 flex-1 truncate font-mono text-xs text-ink-muted"
                                      title={`UnionID: ${identity.unionId}`}
                                    >
                                      {identity.unionId}
                                    </code>
                                    {!identity.unionId.includes("*") && (
                                      <Tooltip content="复制 UnionID" side="top">
                                        <IconButton
                                          label="复制 UnionID"
                                          onClick={() =>
                                            void copyText(identity.unionId ?? "", "UnionID")
                                          }
                                        >
                                          <Copy className="h-3.5 w-3.5" />
                                        </IconButton>
                                      </Tooltip>
                                    )}
                                  </div>
                                ) : identity.provider.startsWith("wechat") ? (
                                  <p className="mt-1.5 text-xs text-ink-muted">
                                    未获取 UnionID（小程序需绑定微信开放平台后重新登录）
                                  </p>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : detailUser.wechatOpenId ? (
                        // 双写过渡期兜底：迁移前历史数据可能仅有旧列
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="success">微信已绑定（历史数据）</Badge>
                          <span className="text-sm text-ink-muted">
                            该账户仅有旧版微信标识，可在绑定后查看完整平台身份。
                          </span>
                        </div>
                      ) : (
                        <p className="text-sm text-ink-muted">未绑定第三方平台</p>
                      )}
                    </DetailSection>
                    {detailUser.status !== "DELETED" &&
                      (canPhoneWrite || canRequestPhone || canMergeUsers || canSecurityWrite) && (
                        <DetailSection title="账户安全与客服代办">
                          <UserAccountSecurityTools
                            user={detailUser}
                            isOwner={isOwnerActor}
                            canPhoneWrite={canPhoneWrite}
                            canRequestPhone={canRequestPhone}
                            canMerge={canMergeUsers}
                            canSecurityWrite={canSecurityWrite}
                            runWithStepUp={runWithStepUp}
                            onChanged={handleDetailChanged}
                          />
                        </DetailSection>
                      )}

                    <DetailSection
                      title="收货地址"
                      meta={detailAddresses.length > 0 ? `${detailAddresses.length} 条` : undefined}
                      action={
                        canWriteUsers && detailUser.status !== "DELETED" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canRevealPhone}
                            title={
                              !canRevealPhone ? "地址纠错需要完整手机号与地址查看权限" : undefined
                            }
                            onClick={() => setAddressCreateOpen(true)}
                          >
                            新增地址
                          </Button>
                        ) : undefined
                      }
                    >
                      {detailUser.status === "DELETED" ? (
                        <Empty title="已注销账户地址不可修改" className="py-8" />
                      ) : canWriteUsers ? (
                        <AddressCorrectionPanel
                          userId={detailUser.id}
                          addresses={detailAddresses}
                          canReadSensitive={canRevealPhone}
                          runWithStepUp={runWithStepUp}
                          onChanged={handleDetailChanged}
                          createOpen={addressCreateOpen}
                          onCreateOpenChange={setAddressCreateOpen}
                        />
                      ) : detailAddresses.length === 0 ? (
                        <Empty title="暂无收货地址" className="py-8" />
                      ) : (
                        <div className="space-y-2">
                          {detailAddresses.map((a) => (
                            <div
                              key={a.id}
                              className="rounded-control border border-line bg-surface-subtle px-3 py-2.5"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-medium text-ink">{a.recipient}</p>
                                <span className="text-xs text-ink-muted">
                                  {formatPhoneDisplay(a.phone)}
                                </span>
                                {a.isDefault && <Badge variant="primary">默认</Badge>}
                              </div>
                              <p className="mt-1 break-words text-sm leading-5 text-ink-secondary">
                                {a.region} {a.detail}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>

                    <DetailSection title="授权状态">
                      {detailUser.status === "DELETED" ? (
                        <Empty
                          title="账号已注销"
                          description="当前授权状态已清理；历史同意证据已去标识化归档。"
                          className="py-8"
                        />
                      ) : (
                        <UserConsentPanel key={detailUser.id} userId={detailUser.id} />
                      )}
                    </DetailSection>

                    <DetailSection
                      title="登录历史"
                      meta={
                        detailLoginAttempts.length > 0
                          ? `最近 ${detailLoginAttempts.length} 条`
                          : undefined
                      }
                      action={
                        detailLoginAttempts.length > 0 ? (
                          <Switch
                            label="仅看失败"
                            checked={loginFailedOnly}
                            onChange={setLoginFailedOnly}
                          />
                        ) : undefined
                      }
                      bodyClassName="p-0"
                    >
                      {detailLoginAttempts.length === 0 ? (
                        <Empty title="暂无登录记录" className="py-8" />
                      ) : (
                        (() => {
                          const visibleAttempts = loginFailedOnly
                            ? detailLoginAttempts.filter((a) => !a.success)
                            : detailLoginAttempts;
                          return visibleAttempts.length === 0 ? (
                            <Empty title="最近记录中没有失败登录" className="py-8" />
                          ) : (
                            <div className="divide-y divide-line">
                              {visibleAttempts.map((a) => (
                                <div
                                  key={a.id}
                                  data-event-key={`login:${a.id}`}
                                  className={cn(
                                    "py-3",
                                    highlightedEventKey === `login:${a.id}` && "bg-surface-subtle"
                                  )}
                                >
                                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                                    <div className="flex min-w-0 items-center gap-2">
                                      <span
                                        aria-hidden="true"
                                        className={`inline-flex h-2 w-2 flex-shrink-0 rounded-full ${
                                          a.success ? "bg-status-success-fg" : "bg-status-danger-fg"
                                        }`}
                                      />
                                      <span className="sr-only">
                                        {a.success ? "登录成功" : "登录失败"}
                                      </span>
                                      <span className="text-sm text-ink">
                                        {LOGIN_TYPE_LABELS[a.type] || a.type}
                                      </span>
                                      {!a.success && (
                                        <Badge variant="danger">{a.reason || "失败"}</Badge>
                                      )}
                                      {a.clientId && (
                                        <span className="truncate text-xs text-ink-muted">
                                          {a.clientId}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-3 text-xs text-ink-muted sm:justify-end">
                                      {a.ipAddress && (
                                        <span className="w-28 truncate text-right font-mono">
                                          {a.ipAddress}
                                        </span>
                                      )}
                                      <span className="w-[128px] shrink-0 text-right tabular-nums">
                                        {formatDate(a.createdAt)}
                                      </span>
                                    </div>
                                  </div>
                                  {a.userAgent && (
                                    <details className="mt-1 text-xs text-ink-muted">
                                      <summary className="cursor-pointer list-none truncate rounded-sm transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 [&::-webkit-details-marker]:hidden">
                                        {a.userAgent}
                                      </summary>
                                      <p className="mt-1 break-all text-ink-muted">{a.userAgent}</p>
                                    </details>
                                  )}
                                </div>
                              ))}
                            </div>
                          );
                        })()
                      )}
                    </DetailSection>
                  </div>
                )}

                {/* 测肤档案 */}
                {activeDetailTab === "advisor" && canReadAdvisorOverview && (
                  <UserAdvisorPanel
                    key={detailUser.id}
                    userId={detailUser.id}
                    mainStatus={detailUser.status}
                  />
                )}

                {/* 顾问画像 */}
                {activeDetailTab === "advisor-profile" && canReadAdvisorProfile && (
                  <UserAdvisorProfilePanel
                    key={detailUser.id}
                    userId={detailUser.id}
                    canReadReport={canReadAdvisorReport}
                  />
                )}

                {activeDetailTab === "assets" && (
                  <div className="space-y-4">
                    <dl className="grid grid-cols-1 gap-px border border-line bg-line sm:grid-cols-3">
                      <div className="min-w-0 space-y-1 bg-surface p-3">
                        <dt className="text-xs text-ink-muted">可用积分</dt>
                        <dd className="text-sm font-semibold tabular-nums text-ink">
                          {detailPoints ? detailPoints.available.toLocaleString() : "—"}
                        </dd>
                      </div>
                      <div className="min-w-0 space-y-1 bg-surface p-3">
                        <dt className="text-xs text-ink-muted">累计兑换</dt>
                        <dd className="text-sm font-semibold tabular-nums text-ink">
                          {detailPoints ? `${detailPoints.redemptionTotal} 次` : "—"}
                        </dd>
                      </div>
                      <div className="min-w-0 space-y-1 bg-surface p-3">
                        <dt className="text-xs text-ink-muted">流水记录</dt>
                        <dd className="text-sm font-semibold tabular-nums text-ink">
                          {ledgerTotal > 0 ? `${ledgerTotal} 条` : "—"}
                        </dd>
                      </div>
                    </dl>

                    <DetailSection
                      title="积分流水"
                      meta={ledgerTotal > 0 ? `共 ${ledgerTotal} 条` : undefined}
                      action={
                        ledgerTotal > 0 && canReadPoints ? (
                          <DetailSectionLink
                            href={`/admin/points-ledger?search=${encodeURIComponent(detailUser.id)}`}
                          >
                            查看全部
                          </DetailSectionLink>
                        ) : undefined
                      }
                      bodyClassName="p-0"
                    >
                      {ledgerLoading ? (
                        <div className="space-y-2 py-3" aria-busy="true" aria-live="polite">
                          <span className="sr-only">加载积分流水</span>
                          {Array.from({ length: 3 }).map((_, index) => (
                            <Skeleton key={index} className="h-10 rounded-control" />
                          ))}
                        </div>
                      ) : ledgerItems.length === 0 ? (
                        <Empty title="暂无积分流水" className="py-8" />
                      ) : (
                        <div className="divide-y divide-line">
                          {ledgerItems.map((item) => {
                            const typeLabel = POINT_TYPE_LABELS[item.type] || item.type;
                            const note = item.note?.trim();
                            return (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-3 py-3"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm text-ink">
                                    <span className="font-medium">{typeLabel}</span>
                                    {note && note !== typeLabel && (
                                      <>
                                        <span className="mx-1 text-ink-faint">·</span>
                                        <span className="text-xs text-ink-muted" title={note}>
                                          {note}
                                        </span>
                                      </>
                                    )}
                                  </p>
                                  {(item.remaining != null || item.expiresAt) && (
                                    <p className="mt-0.5 text-xs tabular-nums text-ink-faint">
                                      {item.remaining != null
                                        ? `余额 ${item.remaining.toLocaleString()}`
                                        : ""}
                                      {item.remaining != null && item.expiresAt ? " · " : ""}
                                      {item.expiresAt ? `${formatDate(item.expiresAt)} 过期` : ""}
                                    </p>
                                  )}
                                </div>
                                <div className="flex shrink-0 items-center gap-3">
                                  <span
                                    className={cn(
                                      "min-w-[4rem] text-right text-sm font-medium tabular-nums",
                                      item.amount > 0
                                        ? "text-status-success-fg"
                                        : "text-status-danger-fg"
                                    )}
                                  >
                                    {item.amount > 0
                                      ? `+${item.amount.toLocaleString()}`
                                      : item.amount.toLocaleString()}
                                  </span>
                                  <span className="whitespace-nowrap text-right text-xs tabular-nums text-ink-muted">
                                    {formatDate(item.createdAt)}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {ledgerTotal > 10 && (
                        <div className="border-t border-line py-2">
                          <Pagination
                            page={ledgerPage}
                            pageSize={10}
                            total={ledgerTotal}
                            showTotal={false}
                            onChange={(next) => detailUser && fetchLedger(detailUser.id, next)}
                          />
                        </div>
                      )}
                    </DetailSection>

                    <DetailSection
                      title="积分兑换记录"
                      meta={
                        detailPoints &&
                        detailPoints.redemptionTotal > detailPoints.redemptions.length
                          ? `展示最近 ${detailPoints.redemptions.length} 条`
                          : undefined
                      }
                      action={
                        detailPoints && detailPoints.redemptionTotal > 0 && canReadRedemptions ? (
                          <DetailSectionLink
                            href={`/admin/point-gifts?tab=ALL${
                              userSearchKey ? `&search=${encodeURIComponent(userSearchKey)}` : ""
                            }`}
                          >
                            查看全部
                          </DetailSectionLink>
                        ) : undefined
                      }
                      bodyClassName="p-0"
                    >
                      {!detailPoints || detailPoints.redemptions.length === 0 ? (
                        <Empty title="暂无兑换记录" className="py-8" />
                      ) : (
                        <div className="divide-y divide-line">
                          {detailPoints.redemptions.map((r) => (
                            <div
                              key={r.id}
                              data-event-key={`redemption:${r.id}`}
                              className={cn(
                                "py-3",
                                highlightedEventKey === `redemption:${r.id}` &&
                                  "-mx-2 rounded-control bg-surface-subtle px-2"
                              )}
                            >
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2">
                                  <p
                                    className="truncate text-sm font-medium text-ink"
                                    title={r.productName}
                                  >
                                    {r.productName}
                                  </p>
                                  <span className="shrink-0 text-xs text-ink-muted">
                                    -{r.points.toLocaleString()} 分
                                  </span>
                                </div>
                                <StatusBadge
                                  domain="redemption"
                                  status={r.status}
                                  className="shrink-0"
                                />
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                                <span>{formatDate(r.createdAt)}</span>
                                {r.fulfilledAt && <span>发货于 {formatDate(r.fulfilledAt)}</span>}
                                <span>参考价 ¥{r.priceYuan.toLocaleString()}</span>
                                {r.waybillNo && (
                                  <span>
                                    {r.carrier === "SF" ? "顺丰" : "快递"} · {r.waybillNo}
                                  </span>
                                )}
                              </div>
                              {r.address && (
                                <p className="mt-1 break-words text-xs text-ink-muted">
                                  快照收货：{r.recipient}{" "}
                                  {r.phone ? formatPhoneDisplay(r.phone) : ""} {r.address}
                                </p>
                              )}
                              {detailUser.status !== "DELETED" && (
                                <RedemptionCorrectionActions
                                  redemption={r}
                                  canReadSensitive={canRevealPhone}
                                  canFulfill={canFulfillRedemptions}
                                  canAfterSales={canAfterSales}
                                  runWithStepUp={runWithStepUp}
                                  onChanged={handleDetailChanged}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>
                  </div>
                )}

                {/* 消费与成长 */}
                {activeDetailTab === "growth" && (
                  <div className="space-y-4">
                    <DetailSection title="等级概览">
                      <DescriptionList columns={2} density="compact">
                        <DescriptionItem label="会员等级">
                          {detailUser.membershipLevel &&
                          MEMBERSHIP_LEVELS.has(detailUser.membershipLevel) ? (
                            <StatusBadge
                              domain="membershipLevel"
                              status={detailUser.membershipLevel}
                            />
                          ) : (
                            <span className="text-ink-muted">未设置</span>
                          )}
                        </DescriptionItem>
                        <DescriptionItem label="累计消费">
                          <span className="font-medium tabular-nums">
                            {detailUser.totalSpent != null
                              ? `¥${detailUser.totalSpent.toLocaleString()}`
                              : "¥0"}
                          </span>
                        </DescriptionItem>
                        <DescriptionItem label="银卡激活时间">
                          {detailUser.silverActivatedAt ? (
                            formatDate(detailUser.silverActivatedAt)
                          ) : (
                            <span className="text-ink-muted">未激活</span>
                          )}
                        </DescriptionItem>
                        <DescriptionItem label="金卡激活时间">
                          {detailUser.goldActivatedAt ? (
                            formatDate(detailUser.goldActivatedAt)
                          ) : (
                            <span className="text-ink-muted">未激活</span>
                          )}
                        </DescriptionItem>
                        <DescriptionItem label="钻石卡激活时间">
                          {detailUser.diamondActivatedAt ? (
                            formatDate(detailUser.diamondActivatedAt)
                          ) : (
                            <span className="text-ink-muted">未激活</span>
                          )}
                        </DescriptionItem>
                        <DescriptionItem label="最近等级变更">
                          {detailLevelChanges[0] ? (
                            formatDate(detailLevelChanges[0].createdAt)
                          ) : (
                            <span className="text-ink-muted">无变更</span>
                          )}
                        </DescriptionItem>
                      </DescriptionList>
                      <div className="mt-3 space-y-2 border-t border-line pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1 text-ink-muted">
                            等级进度
                            <Tooltip
                              content="激活时间为首次达到该等级的时间；等级按累计消费实时判定，可升可降。"
                              side="top"
                            >
                              <span
                                tabIndex={0}
                                role="img"
                                aria-label="等级进度说明"
                                className="inline-flex cursor-help items-center rounded-full text-ink-faint transition-colors hover:text-ink-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                              >
                                <Info className="h-3.5 w-3.5" aria-hidden="true" />
                              </span>
                            </Tooltip>
                          </span>
                          <span className="tabular-nums text-ink-muted">
                            {levelProgress?.percent ?? 0}%
                          </span>
                        </div>
                        <div
                          className="h-1.5 overflow-hidden rounded-full bg-surface-muted"
                          role="progressbar"
                          aria-label="会员等级进度"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={levelProgress?.percent ?? 0}
                        >
                          <div
                            className="h-full rounded-full bg-brand-primary"
                            style={{ width: `${levelProgress?.percent ?? 0}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs tabular-nums text-ink-muted">
                          <span>
                            {levelProgress?.target
                              ? `累计消费 ¥${levelProgress.spent.toLocaleString()} / ¥${levelProgress.target.toLocaleString()}`
                              : `累计消费 ¥${(levelProgress?.spent ?? 0).toLocaleString()}`}
                          </span>
                          <span>
                            {levelProgress?.next
                              ? levelProgress.gap > 0
                                ? `还差 ¥${levelProgress.gap.toLocaleString()} 升级${getStatusLabel(
                                    "membershipLevel",
                                    levelProgress.next
                                  )}`
                                : `已满足${getStatusLabel(
                                    "membershipLevel",
                                    levelProgress.next
                                  )}升级条件`
                              : "已达最高等级"}
                          </span>
                        </div>
                      </div>
                    </DetailSection>

                    <DetailSection title="等级变更轨迹" bodyClassName="p-0">
                      {detailLevelChanges.length === 0 ? (
                        <p className="py-4 text-center text-xs text-ink-muted">
                          暂无等级变更记录 · 注册即为当前等级
                        </p>
                      ) : (
                        <div className="divide-y divide-line">
                          {detailLevelChanges.map((c) => (
                            <div
                              key={c.id}
                              data-event-key={`level:${c.id}`}
                              className={cn(
                                "flex flex-wrap items-center justify-between gap-2 py-3",
                                highlightedEventKey === `level:${c.id}` && "bg-surface-subtle"
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-2 text-sm">
                                <StatusBadge domain="membershipLevel" status={c.fromLevel} />
                                <span className="text-ink-muted">→</span>
                                <StatusBadge domain="membershipLevel" status={c.toLevel} />
                                {c.note && (
                                  <span
                                    className="max-w-[16rem] truncate text-xs text-ink-muted"
                                    title={c.note}
                                  >
                                    {c.note}
                                  </span>
                                )}
                              </div>
                              <span className="w-[128px] shrink-0 text-right text-xs tabular-nums text-ink-muted">
                                {formatDate(c.createdAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>

                    <DetailSection
                      title="消费补录记录"
                      meta={
                        detailAdjustmentTotal > 0
                          ? detailAdjustmentTotal > detailAdjustments.length
                            ? `共 ${detailAdjustmentTotal} 条，展示最近 ${detailAdjustments.length} 条`
                            : `共 ${detailAdjustmentTotal} 条`
                          : undefined
                      }
                      action={
                        detailAdjustmentTotal > 0 && canReadSpent ? (
                          <DetailSectionLink
                            href={`/admin/spent-adjustments?status=ALL${
                              userSearchKey ? `&search=${encodeURIComponent(userSearchKey)}` : ""
                            }`}
                          >
                            查看全部
                          </DetailSectionLink>
                        ) : undefined
                      }
                      bodyClassName="p-0"
                    >
                      {detailAdjustments.length === 0 ? (
                        <Empty title="暂无消费记录" className="py-8" />
                      ) : (
                        <div className="divide-y divide-line">
                          {detailAdjustments.map((a) => (
                            <div
                              key={a.id}
                              data-event-key={`spent:${a.id}`}
                              className={cn(
                                "py-3",
                                highlightedEventKey === `spent:${a.id}` &&
                                  "-mx-2 rounded-control bg-surface-subtle px-2"
                              )}
                            >
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2">
                                  <p
                                    className="truncate font-mono text-sm text-ink"
                                    title={a.orderNo}
                                  >
                                    {a.orderNo}
                                  </p>
                                  <span className="shrink-0 text-xs text-ink-muted">
                                    {SPENT_CHANNEL_LABELS[
                                      a.channel as keyof typeof SPENT_CHANNEL_LABELS
                                    ] ?? a.channel}
                                  </span>
                                  {a.source === "ADMIN" && (
                                    <Badge variant="warning" size="sm">
                                      {SPENT_SOURCE_LABELS.ADMIN}
                                      {a.createdByAdminName ? ` · ${a.createdByAdminName}` : ""}
                                    </Badge>
                                  )}
                                </div>
                                <StatusBadge
                                  domain="spentApplication"
                                  status={a.status}
                                  className="shrink-0"
                                />
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                                <span>{formatDate(a.createdAt)}</span>
                                {a.amountClaimed != null && (
                                  <span>申报 ¥{a.amountClaimed.toLocaleString()}</span>
                                )}
                                {a.reviewAmount != null && (
                                  <span className="text-status-success-strong">
                                    入账 ¥{a.reviewAmount.toLocaleString()}
                                  </span>
                                )}
                              </div>
                              {a.status === "REJECTED" && a.reviewNote && (
                                <p className="mt-1 text-xs text-status-danger-fg">
                                  驳回原因：{a.reviewNote}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </Modal>
      {/* 人工调整积分弹窗 */}
      <Modal
        open={adjustOpen}
        onClose={() => {
          if (adjusting) return;
          closeAdjustModal();
        }}
        title="调整用户积分"
        closeOnBackdrop={false}
        closeGuard={() => !adjusting && guardCloseAdjust(closeAdjustModal)}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              onClick={() => guardCloseAdjust(closeAdjustModal)}
              disabled={adjusting}
            >
              取消
            </Button>
            <Button onClick={handleAdjustPoints} loading={adjusting}>
              确认调整
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-secondary">
            正数为增加（6
            个月有效期，可参与兑礼与过期清理），负数为扣减（直接冲减可用积分，可为负）。操作将写入审计日志，请填写可追溯的原因。
          </p>
          <Input
            label="调整分值"
            required
            type="number"
            data-autofocus
            value={adjustAmount}
            onChange={(e) => setAdjustAmount(e.target.value)}
            placeholder="如 100 或 -50"
          />
          <Textarea
            label="调整原因"
            required
            value={adjustNote}
            onChange={(e) => setAdjustNote(e.target.value)}
            rows={3}
            maxLength={200}
            placeholder="如：客服补偿 / 退款冲正 / 活动奖励"
          />
        </div>
      </Modal>

      {/* 修改生日弹窗 */}
      <Modal
        open={birthdayEditOpen}
        onClose={() => {
          if (!birthdaySaving) setBirthdayEditOpen(false);
        }}
        title="修改用户生日"
        closeOnBackdrop={false}
        closeGuard={() => !birthdaySaving && guardCloseBirthday(() => setBirthdayEditOpen(false))}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="outline"
              onClick={handleUnlockBirthday}
              disabled={!detailUser?.birthdayLocked || birthdaySaving}
            >
              仅解锁（不改生日）
            </Button>
            <div className="flex flex-wrap justify-end gap-3">
              <Button
                variant="outline"
                onClick={() => {
                  guardCloseBirthday(() => setBirthdayEditOpen(false));
                }}
                disabled={birthdaySaving}
              >
                取消
              </Button>
              <Button onClick={handleSaveBirthday} loading={birthdaySaving}>
                保存
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-secondary">
            生日用于生日积分发放（每年一次）。保存后会自动锁定；留空保存将清除生日并解锁，
            用户可自行重新设置。操作将写入审计日志。
          </p>
          <Input
            label="生日"
            type="date"
            data-autofocus
            value={birthdayInput}
            min="1900-01-01"
            // 生日不能晚于今天，避免未来日期影响生日积分发放
            max={`${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`}
            onChange={(e) => setBirthdayInput(e.target.value)}
          />
        </div>
      </Modal>

      {/* 解绑外部身份确认 */}
      <ConfirmDialog
        open={!!identityUnbindTarget}
        onClose={() => {
          setIdentityUnbindTarget(null);
          setIdentityUnbindReason("");
        }}
        onConfirm={confirmIdentityUnbind}
        title="解绑外部身份"
        description={`确定解绑「${identityUnbindTarget?.label ?? ""}」吗？解绑后该平台将无法登录此账号，用户可在登录页重新绑定。`}
        confirmText="确认解绑"
        confirmDisabled={identityUnbindReason.trim().length < 2}
        type="danger"
        loading={identityUnbinding}
      >
        <Input
          label="解绑原因 / 工单号（必填）"
          value={identityUnbindReason}
          maxLength={200}
          onChange={(event) => setIdentityUnbindReason(event.target.value)}
          placeholder="如：用户反馈绑定错误 / CS-20261110-01"
        />
      </ConfirmDialog>

      {/* 重置密码确认 */}
      <ConfirmDialog
        open={resetPasswordOpen}
        onClose={() => setResetPasswordOpen(false)}
        onConfirm={confirmResetPassword}
        title="重置用户密码"
        description={`确定重置「${detailUser?.nickname || detailUser?.phone || ""}」的密码吗？将生成一次性临时密码，并强制下线该用户全部会话（含 SSO）。该操作需输入二次验证码确认。`}
        confirmText="确认重置"
        type="danger"
        loading={resetPasswordLoading}
      />

      {/* 临时密码展示（仅一次） */}
      <Modal
        open={!!tempPassword}
        onClose={() => setTempPassword(null)}
        title="临时密码（仅显示一次）"
        closeOnBackdrop={false}
        closeOnEscape={false}
        showCloseButton={false}
        footer={
          <div className="flex justify-end">
            <Button
              disabled={!tempPasswordSaved}
              onClick={() => {
                setTempPassword(null);
                setTempPasswordSaved(false);
              }}
            >
              我已保存
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-ink-secondary">
            请立即通过安全渠道将临时密码告知用户，关闭本窗口后无法再次查看。
            用户所有会话已被强制下线。临时密码 24 小时内有效，首次登录后必须修改密码。
          </p>
          <div className="flex items-center gap-2 rounded-control bg-surface-muted px-4 py-3">
            <code className="flex-1 select-all break-all font-mono text-sm text-ink">
              {tempPassword}
            </code>
            <Button
              variant="outline"
              size="sm"
              data-autofocus
              onClick={async () => {
                if (!tempPassword) return;
                try {
                  await navigator.clipboard.writeText(tempPassword);
                  toast.success("已复制");
                } catch {
                  toast.error("复制失败，请手动选择复制");
                }
              }}
            >
              复制
            </Button>
          </div>
          <Alert tone="warning" density="sm">
            <Checkbox
              checked={tempPasswordSaved}
              onChange={setTempPasswordSaved}
              label="我已安全保存临时密码"
              description="临时密码仅显示一次，关闭后无法再次查看。"
            />
          </Alert>
        </div>
      </Modal>

      {/* 状态变更确认 */}
      <ConfirmDialog
        open={!!statusTarget}
        onClose={() => {
          setStatusTarget(null);
          setStatusReason("");
        }}
        onConfirm={confirmStatusChange}
        title="修改用户状态"
        type={statusTarget?.status === "BANNED" ? "danger" : "warning"}
        description={
          statusTarget
            ? `确定要将该用户状态设置为「${getStatusLabel("userStatus", statusTarget.status)}」吗？${userStatusDescriptions[statusTarget.status]}`
            : ""
        }
        confirmText="确认修改"
        confirmDisabled={statusReason.trim().length < 2}
        loading={statusLoading}
      >
        <Input
          label="变更原因 / 工单号（必填）"
          value={statusReason}
          maxLength={200}
          onChange={(event) => setStatusReason(event.target.value)}
          placeholder="如：风控审核 / CS-20261110-01"
        />
      </ConfirmDialog>

      <UserDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={onDeleted}
      />

      {approvalTarget && (
        <ApprovalRequestDialog
          open
          onClose={() => setApprovalTarget(null)}
          initialPolicyKey={approvalTarget.policyKey}
          initialValues={approvalTarget.values}
          lockPolicy
        />
      )}
      {totpModal}
    </>
  );
}
