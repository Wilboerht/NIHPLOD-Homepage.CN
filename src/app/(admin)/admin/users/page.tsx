"use client";
import {
  TableCheckbox,
  AdminSearchInput,
  DataTable,
  DetailSkeleton,
  IconButton,
  PageStack,
  PanelCard,
  RequirePermission,
  StatusBadge,
  type Column,
  Alert,
} from "@/components/admin";
import { Skeleton } from "@/components/ui/Skeleton";

/**
 * 用户管理页面
 */
import {
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  RefreshCw,
  Download,
  Eye,
  EyeOff,
  Clock,
  ChevronRight,
  User,
  Smartphone,
  Ban,
  CheckCircle,
  Lock,
  Award,
  Wallet,
  Coins,
  Gift,
  CalendarDays,
  UserX,
  Trash2,
  KeyRound,
  MapPin,
  ReceiptText,
  History,
  Sparkles,
  ShieldCheck,
  Copy,
  X,
  LayoutDashboard,
  MoreHorizontal,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Dropdown, type DropdownItem } from "@/components/ui/Dropdown";
import { Empty } from "@/components/ui/Empty";
import { apiGet, apiPatch, apiPost, apiDelete, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { downloadFromUrl } from "@/lib/client-download";
import { cn } from "@/lib/utils";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { createClientRequestId } from "@/lib/request-id";
import { useRowSelection } from "@/hooks/useRowSelection";
import { apiConsole } from "@/lib/logger";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useSensitiveReveal } from "@/hooks/useSensitiveReveal";
import { useUrlDetail } from "@/hooks/useUrlDetail";
import { PageHeader } from "@/components/admin/PageHeader";
import { UserAvatar } from "@/components/admin/UserAvatar";
import { UserAdvisorPanel } from "@/components/admin/UserAdvisorPanel";
import { UserAdvisorProfilePanel } from "@/components/admin/users/UserAdvisorProfilePanel";
import { UserConsentPanel } from "@/components/admin/UserConsentPanel";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  ApprovalRequestDialog,
  type ApprovalInitialValues,
} from "@/components/admin/ApprovalRequestDialog";
import type { ApprovalPolicyKey } from "@/lib/admin-approval-policy";
import { SPENT_CHANNEL_LABELS, SPENT_SOURCE_LABELS } from "@/lib/spent-adjustment-meta";
import { getStatusLabel } from "@/lib/admin-status";
import type { UserExportGroup } from "@/lib/user-export";
import { UserExportDialog } from "./UserExportDialog";
import {
  AddressCorrectionPanel,
  ProfileCorrectionControl,
  RedemptionCorrectionActions,
} from "@/components/admin/UserCorrectionControls";
import { UserAccountSecurityTools } from "@/components/admin/UserAccountSecurityTools";

const USER_STATUSES = ["ACTIVE", "SUSPENDED", "BANNED", "DELETED"] as const;
type UserStatus = (typeof USER_STATUSES)[number];

interface UserItem {
  id: string;
  phone: string | null;
  nickname: string | null;
  avatar: string | null;
  status: UserStatus;
  membershipLevel: string | null;
  createdAt: string;
}

const userStatusDescriptions: Record<UserStatus, string> = {
  ACTIVE: "账号可正常登录和使用",
  SUSPENDED: "账号暂时无法登录，可解冻恢复",
  BANNED: "长期封禁，用户不能自助恢复；非 super admin 解封需 owner 审批",
  DELETED: "账号已注销并匿名化，不可恢复",
};

const MEMBERSHIP_LEVELS = new Set(["REGULAR", "SILVER", "GOLD", "DIAMOND"]);

type DetailTab =
  | "overview"
  | "basic"
  | "advisor"
  | "advisor-profile"
  | "consent"
  | "points"
  | "address"
  | "spent"
  | "growth"
  | "login";

const DETAIL_TABS: { key: DetailTab; label: string; icon: LucideIcon }[] = [
  { key: "overview", label: "概览", icon: LayoutDashboard },
  { key: "basic", label: "账号资料", icon: User },
  { key: "advisor", label: "测肤档案", icon: Sparkles },
  { key: "advisor-profile", label: "顾问画像", icon: Lock },
  { key: "consent", label: "授权状态", icon: ShieldCheck },
  { key: "points", label: "积分与兑换", icon: Wallet },
  { key: "address", label: "收货地址", icon: MapPin },
  { key: "spent", label: "消费记录", icon: ReceiptText },
  { key: "growth", label: "等级成长", icon: Award },
  { key: "login", label: "登录历史", icon: History },
];

const DETAIL_TAB_KEYS = new Set<DetailTab>(DETAIL_TABS.map((tab) => tab.key));

function isDetailTab(value: string | null): value is DetailTab {
  return Boolean(value && DETAIL_TAB_KEYS.has(value as DetailTab));
}

const formatDate = formatDateTime;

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
    <section className={cn("min-w-0", className)}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium text-ink">{title}</h3>
          {meta && <span className="text-xs text-ink-muted">{meta}</span>}
        </div>
        {action}
      </div>
      <div className={cn("pt-3", bodyClassName)}>{children}</div>
    </section>
  );
}

/** 积分等主指标头：与 DetailSection 使用一致的分隔线，但数字更突出 */
function DetailMetricHeader({
  label,
  value,
  description,
  action,
}: {
  label: string;
  value: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-ink-muted">{label}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{value}</p>
        {description && <p className="mt-1 text-xs text-ink-muted">{description}</p>}
      </div>
      {action}
    </div>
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

/** 资料矩阵单元：标签在上、值在下，多列排布时保持视觉整齐 */
function DetailRow({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 bg-surface px-3 py-2.5", className)}>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-sm text-ink">{children}</dd>
    </div>
  );
}

function OverviewMetricCard({
  label,
  value,
  hint,
  icon,
  onJump,
}: {
  label: string;
  value: ReactNode;
  hint: string;
  icon: ReactNode;
  onJump: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onJump}
      aria-label={`${label}，${hint}`}
      className="group flex min-w-0 flex-col rounded-control border border-line bg-surface p-3 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-muted">{label}</span>
        <span className="text-ink-muted transition-colors group-hover:text-brand-primary [&_svg]:h-4 [&_svg]:w-4">
          {icon}
        </span>
      </span>
      <span className="mt-1 text-xl font-semibold tabular-nums leading-tight text-ink">
        {value}
      </span>
      <span className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted">
        {hint}
        <ChevronRight
          className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
          aria-hidden="true"
        />
      </span>
    </button>
  );
}

function OverviewFact({
  label,
  icon,
  children,
  onJump,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  onJump?: () => void;
}) {
  const content = (
    <>
      <span className="mt-0.5 text-ink-muted [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      <span className="min-w-0">
        <span className="block text-xs text-ink-muted">{label}</span>
        <span className="mt-0.5 block min-w-0 text-sm text-ink">{children}</span>
      </span>
    </>
  );

  if (!onJump) {
    return (
      <div className="flex min-w-0 items-start gap-2.5 rounded-control bg-surface-subtle px-3 py-2.5">
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onJump}
      className="flex min-w-0 items-start gap-2.5 rounded-control bg-surface-subtle px-3 py-2.5 text-left transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
    >
      {content}
      <ChevronRight
        className="ml-auto mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint"
        aria-hidden="true"
      />
    </button>
  );
}

function UserDetailSkeleton() {
  return <DetailSkeleton tabs={DETAIL_TABS.length} fields={8} flush />;
}

interface DeletePreflight {
  userId: string;
  status: UserStatus;
  totalSpent: number;
  pointsAvailable: number;
  pendingRedemptions: number;
  activeAfterSales: number;
  externalIdentities: number;
  independentRecords: {
    contactMessages: number;
    jobApplications: number;
    note: string;
  };
}

interface UserDetail {
  id: string;
  phone: string | null;
  phoneVerified: boolean;
  nickname: string | null;
  avatar: string | null;
  gender: string | null;
  status: UserStatus;
  membershipLevel: string | null;
  totalSpent: number | null;
  silverActivatedAt: string | null;
  goldActivatedAt: string | null;
  diamondActivatedAt: string | null;
  wechatOpenId: string | null;
  wechatUnionId: string | null;
  birthday: string | null;
  birthdayLocked: boolean;
  // 多平台外部身份（聚合框架单一数据源）
  externalIdentities?: {
    id: string;
    provider: string;
    subjectId: string;
    unionId: string | null;
    metadata: unknown;
    // 来源小程序（metadata.mpClientId 解析；存量行无此字段）
    mpClientId?: string | null;
    clientName?: string | null;
    createdAt: string;
  }[];
  accountDeletion?: {
    id: string;
    status: string;
    requestedAt: string;
    scheduledAt: string;
    completedAt: string | null;
    cancelledAt: string | null;
    attempts: number;
    lastError: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

interface LoginAttemptItem {
  id: string;
  type: string;
  success: boolean;
  reason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  clientId: string | null;
  createdAt: string;
}

const LOGIN_TYPE_LABELS: Record<string, string> = {
  password: "密码登录",
  sms: "验证码登录",
  admin: "管理员登录",
  wechat: "微信登录",
  douyin: "抖音登录",
};

interface RedemptionDetailItem {
  id: string;
  productName: string;
  priceYuan: number;
  points: number;
  status:
    | "PENDING"
    | "FULFILLED"
    | "COMPLETED"
    | "CANCELLED"
    | "AFTER_SALES_REQUESTED"
    | "AFTER_SALES_APPROVED"
    | "AFTER_SALES_REJECTED"
    | "RETURNING"
    | "RETURNED"
    | "REFUNDED"
    | "AFTER_SALES_CLOSED";
  carrier: string | null;
  waybillNo: string | null;
  recipient: string | null;
  phone: string | null;
  address: string | null;
  fulfilledAt: string | null;
  createdAt: string;
}

interface UserDetailPoints {
  available: number;
  redemptions: RedemptionDetailItem[];
  redemptionTotal: number;
}

interface AddressItem {
  id: string;
  recipient: string;
  phone: string;
  region: string;
  detail: string;
  isDefault: boolean;
  createdAt: string;
}

interface SpentAdjustmentItem {
  id: string;
  channel: string;
  orderNo: string;
  amountClaimed: number | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  source: "USER" | "ADMIN";
  createdByAdminName: string | null;
  reviewAmount: number | null;
  reviewNote: string | null;
  createdAt: string;
}

interface LevelChangeItem {
  id: string;
  fromLevel: string;
  toLevel: string;
  note: string | null;
  createdAt: string;
}

interface PointLedgerItem {
  id: string;
  type: string;
  amount: number;
  remaining: number | null;
  note: string | null;
  expiresAt: string | null;
  createdAt: string;
}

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

// 外部身份平台标签（与后端 ExternalIdentity.provider 枚举一一对应；未知 provider 原样显示）
const providerLabelMap: Record<string, string> = {
  wechat_open: "微信开放平台",
  wechat_mp: "微信服务号",
  wechat_miniprogram: "微信小程序",
  douyin: "抖音",
};

/** 安全读取 ExternalIdentity metadata（Json 字段）中的平台昵称 */
function getIdentityNickname(metadata: unknown): string | null {
  if (metadata && typeof metadata === "object" && "nickname" in metadata) {
    const nickname = (metadata as { nickname?: unknown }).nickname;
    return typeof nickname === "string" && nickname ? nickname : null;
  }
  return null;
}

function AdminUsersContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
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

  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 0 });

  const rawPage = Number(searchParams.get("page") || "1");
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(1000, Math.trunc(rawPage)) : 1;
  const rawPageSize = Number(searchParams.get("pageSize") || "20");
  const pageSize = [10, 20, 50, 100].includes(rawPageSize) ? rawPageSize : 20;
  const search = searchParams.get("search") || "";
  const status = searchParams.get("status") || "";
  const level = searchParams.get("level") || "";

  // 批量操作状态（翻页/筛选/搜索变化时自动清空勾选）
  const userSelection = useRowSelection<UserItem>(
    (u) => u.id,
    `${page}|${pageSize}|${search}|${status}|${level}`
  );
  const { selectedIds, selectedCount } = userSelection;
  const [batchTarget, setBatchTarget] = useState<{ status: UserStatus } | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);

  // 模态框状态
  const [detailOpen, setDetailOpen] = useState(false);
  const { value: userParam, open: openUserUrl, close: closeUserUrl } = useUrlDetail("user");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const [detailUser, setDetailUser] = useState<UserDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailPoints, setDetailPoints] = useState<UserDetailPoints | null>(null);
  const [detailAddresses, setDetailAddresses] = useState<AddressItem[]>([]);
  const [detailAdjustments, setDetailAdjustments] = useState<SpentAdjustmentItem[]>([]);
  const [detailAdjustmentTotal, setDetailAdjustmentTotal] = useState(0);
  const [detailLevelChanges, setDetailLevelChanges] = useState<LevelChangeItem[]>([]);
  const [activeDetailTab, setActiveDetailTab] = useState<DetailTab>("overview");
  const panelRef = useRef<HTMLDivElement>(null);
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

  // 权限（导航与按钮按权限点收敛，服务端为最终权威）
  const { can: canAdmin, role } = useAdminPermissions();
  const isOwnerActor = role === "owner";
  const canExportUsers = canAdmin("users:export");
  const canWriteUsers = canAdmin("users:write");
  const canDeleteUsers = canAdmin("users:delete");
  const canSecurityWrite = canAdmin("users:security:write");
  const canPhoneWrite = canAdmin("users:phone:write");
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
  /** 分区切换统一入口：同步 URL（支持刷新/分享恢复）并把内容区滚回顶部 */
  const updateDetailTabParam = (tab: DetailTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "overview") params.delete("tab");
    else params.set("tab", tab);
    const query = params.toString();
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
  };

  const goToTab = (tab: DetailTab) => {
    setActiveDetailTab(tab);
    updateDetailTabParam(tab);
    requestAnimationFrame(() => {
      panelRef.current?.scrollIntoView({ block: "start", inline: "nearest" });
    });
  };

  const handleDetailTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    tabs: typeof DETAIL_TABS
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
    document.getElementById(`detail-tab-${nextTab.key}`)?.focus();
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
  const initialBirthday = detailUser?.birthday
    ? new Date(detailUser.birthday).toISOString().slice(0, 10)
    : "";
  const isAdjustDirty = adjustOpen && (adjustAmount !== "" || adjustNote !== "");
  const isBirthdayDirty = birthdayEditOpen && birthdayInput !== initialBirthday;
  const { guardClose: guardCloseAdjust } = useUnsavedChanges(isAdjustDirty);
  const { guardClose: guardCloseBirthday } = useUnsavedChanges(isBirthdayDirty);
  const [revealedPhone, setRevealedPhone] = useState("");
  const [revealingPhone, setRevealingPhone] = useState(false);
  const {
    revealed: phoneRevealed,
    remainingSeconds: phoneRevealRemaining,
    reveal: markPhoneRevealed,
    hide: hidePhone,
  } = useSensitiveReveal({
    onHide: () => setRevealedPhone(""),
  });
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusTarget, setStatusTarget] = useState<{ id: string; status: UserStatus } | null>(null);
  const [statusReason, setStatusReason] = useState("");
  const [batchReason, setBatchReason] = useState("");
  const [identityUnbindReason, setIdentityUnbindReason] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deletePreflight, setDeletePreflight] = useState<DeletePreflight | null>(null);
  const [deletePreflightError, setDeletePreflightError] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const takeLatestUsers = useLatestRequest();
  const takeLatestDetail = useLatestRequest();
  // 详情与积分流水互不覆盖，避免打开用户详情时把刚加载的流水判为过期
  const takeLatestLedger = useLatestRequest();
  const fetchUsers = useCallback(async () => {
    const isLatest = takeLatestUsers();
    setLoading(true);
    try {
      const data = await apiGet<{ users: UserItem[]; pagination: typeof pagination }>(
        "/api/admin/users",
        {
          page,
          pageSize,
          search,
          status: status || undefined,
          level: level || undefined,
        }
      );
      // 丢弃过期响应：快速切换分页/筛选时只接受最新一次请求
      if (!isLatest()) return;
      setLoadError("");
      setUsers(data.users);
      setPagination(data.pagination);
    } catch (err) {
      if (!isLatest()) return;
      // 会话过期统一回登录页，而不是停留在“列表加载失败”
      if (err instanceof ApiError && err.status === 401) {
        router.push("/admin-login?reauth=1");
        return;
      }
      setLoadError(err instanceof Error ? err.message : "列表加载失败，请重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [page, pageSize, search, status, level, router, takeLatestUsers]);

  useEffect(() => {
    deferInEffect(fetchUsers);
  }, [fetchUsers]);

  const fetchLedger = useCallback(
    async (userId: string, targetPage: number) => {
      const isLatest = takeLatestLedger();
      setLedgerLoading(true);
      try {
        const data = await apiGet<{
          available: number;
          items: PointLedgerItem[];
          pagination: { total: number; totalPages: number };
        }>(`/api/admin/users/${userId}/points`, { page: targetPage, pageSize: 20 });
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
    if (activeDetailTab !== "points" || !detailUserId) return;
    if (ledgerLoadedUserRef.current === detailUserId) return;
    ledgerLoadedUserRef.current = detailUserId;
    deferInEffect(() => fetchLedger(detailUserId, 1));
  }, [activeDetailTab, detailUserId, fetchLedger, ledgerReloadToken]);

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

  const requestDeleteUser = (id: string, label: string) => {
    setDeleteTarget({ id, label });
    setDeleteReason("");
    setDeletePreflight(null);
    setDeletePreflightError(false);
    void apiGet<DeletePreflight>(`/api/admin/users/${id}/delete-preflight`)
      .then(setDeletePreflight)
      .catch(() => setDeletePreflightError(true));
  };

  const confirmDeleteUser = async () => {
    if (
      !deleteTarget ||
      deleteReason.trim().length < 2 ||
      deletePreflight?.userId !== deleteTarget.id
    )
      return;
    const { id } = deleteTarget;
    setDeleteLoading(true);
    try {
      const submit = () => apiDelete(`/api/admin/users/${id}`, { reason: deleteReason.trim() });
      try {
        await submit();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await submit();
      }
      toast.success("用户已删除");
      setDeleteTarget(null);
      if (detailUser?.id === id) {
        setDetailOpen(false);
        setDetailUser(null);
      }
      // 删除的是本页最后一条时回退一页，避免停留在空页
      if (users.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        await fetchUsers();
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "ALREADY_DELETED") {
        // 首次请求可能已成功但响应丢失；重试命中终态时按成功处理并刷新。
        toast.info("该用户已是注销状态");
        setDeleteTarget(null);
        if (detailUser?.id === id) {
          setDetailOpen(false);
          setDetailUser(null);
        }
        await fetchUsers();
        return;
      }
      toast.error(err instanceof Error ? err.message : "删除用户失败");
    } finally {
      setDeleteLoading(false);
    }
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
      await fetchUsers();
      if (detailUser?.id === id) {
        setDetailUser((prev) => (prev ? { ...prev, status: actualStatus } : prev));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "状态修改失败");
    } finally {
      setStatusLoading(false);
    }
  };

  const updateParams = (newParams: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(newParams).forEach(([k, v]) => {
      if (v) params.set(k, v);
      else params.delete(k);
    });
    if (!newParams.page) params.set("page", "1");
    router.push(`/admin/users?${params.toString()}`);
  };

  // URL 中 page 越界（如从分享链接进入）时收敛到最后一页
  useEffect(() => {
    if (pagination.totalPages > 0 && page > pagination.totalPages) {
      updateParams({ page: String(pagination.totalPages) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pagination.totalPages]);

  const handleSelectAll = (checked: boolean) => {
    userSelection.toggleAll(users, checked);
  };

  const isAllSelected = userSelection.isAllSelected(users);
  const isSelectionIndeterminate = userSelection.isIndeterminate(users);

  const confirmBatchChange = async () => {
    if (!batchTarget || selectedIds.size === 0 || batchReason.trim().length < 2) return;
    if (!isOwnerActor) {
      toast.error("批量修改用户状态需要 owner 审批，请到详情页逐条提交申请");
      return;
    }
    const { status: targetStatus } = batchTarget;
    setBatchLoading(true);
    try {
      const result = await runWithStepUp(() =>
        apiPost<{ updated: number; failed?: { id: string; message: string }[] }>(
          "/api/admin/users",
          {
            ids: Array.from(selectedIds),
            status: targetStatus,
            reason: batchReason.trim(),
          }
        )
      );
      if (result === null) return;
      if (result.failed && result.failed.length > 0) {
        toast.warning(
          `已更新 ${result.updated} 个用户，${result.failed.length} 个失败，请查看列表后重试`
        );
      } else {
        toast.success(
          `已将选中的 ${selectedCount} 个用户设置为「${getStatusLabel("userStatus", targetStatus)}」`
        );
      }
      setBatchTarget(null);
      userSelection.clear();
      await fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量操作失败");
    } finally {
      setBatchLoading(false);
    }
  };

  const startExport = async (groups: UserExportGroup[]) => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (level) params.set("level", level);
    params.set("include", groups.join(","));
    const qs = params.toString();
    setExporting(true);
    try {
      const preflight = await runWithStepUp(() =>
        apiGet("/api/admin/users/export", {
          check: "1",
          search: search || undefined,
          status: status || undefined,
          level: level || undefined,
          include: groups.join(","),
        })
      );
      if (preflight === null) return;

      setExportOpen(false);
      const downloaded = await runWithStepUp(() =>
        downloadFromUrl(`/api/admin/users/export?${qs}`, "users-export.zip")
      );
      if (downloaded === null) return;
      toast.success("已开始生成导出文件，请保持页面打开");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "导出失败，请稍后重试");
    } finally {
      setExporting(false);
    }
  };

  const openDetail = async (id: string, preserveTab = false, syncUrl = true) => {
    if (syncUrl) openUserUrl(id);
    const isLatest = takeLatestDetail();
    setDetailOpen(true);
    setDetailLoading(true);
    if (detailUserId !== id || preserveTab) {
      // 切换到另一位用户或变更后刷新详情时清空流水；同一用户重复打开时复用缓存
      ledgerLoadedUserRef.current = null;
      setLedgerItems([]);
      setLedgerPage(1);
      setLedgerTotal(0);
      setLedgerReloadToken((token) => token + 1);
    }
    setDetailUserId(id);
    setDetailUser(null);
    setDetailError("");
    setDetailPoints(null);
    setDetailAddresses([]);
    setDetailAdjustments([]);
    setDetailAdjustmentTotal(0);
    setDetailLevelChanges([]);
    setDetailLoginAttempts([]);
    if (!preserveTab) {
      const tabFromUrl = searchParams.get("tab");
      setActiveDetailTab(isDetailTab(tabFromUrl) ? tabFromUrl : "overview");
    }
    setRevealedPhone("");
    hidePhone();
    try {
      const data = await runWithStepUp(() =>
        apiGet<{
          user: UserDetail;
          points: UserDetailPoints;
          addresses: AddressItem[];
          spentAdjustments: { items: SpentAdjustmentItem[]; total: number };
          levelChanges: LevelChangeItem[];
          loginAttempts: LoginAttemptItem[];
        }>(`/api/admin/users/${id}`)
      );
      if (!isLatest()) return;
      // 取消二次验证：关闭详情弹窗，避免停留在加载骨架
      if (data === null) {
        setDetailOpen(false);
        return;
      }
      setDetailUser(data.user);
      setDetailPoints(data.points);
      setDetailAddresses(data.addresses);
      setDetailAdjustments(data.spentAdjustments.items);
      setDetailAdjustmentTotal(data.spentAdjustments.total);
      setDetailLevelChanges(data.levelChanges ?? []);
      setDetailLoginAttempts(data.loginAttempts ?? []);
    } catch (err) {
      if (!isLatest()) return;
      // 区分真实原因：404 才是「用户不存在」，其他错误（400/500/网络）原样展示便于排查
      setDetailError(err instanceof ApiError ? err.message : "加载失败，请稍后重试");
      apiConsole.error("获取用户详情失败:", err);
    } finally {
      if (isLatest()) setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!userParam) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDetailOpen(false);
      return;
    }
    if (detailOpen && detailUserId === userParam) return;
    void openDetail(userParam, false, false);
    // 仅在 URL 参数变化时同步；openDetail 内部状态变化不应重新触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userParam]);

  /** 显示完整手机号（敏感操作，服务端写审计日志） */
  const revealPhone = async () => {
    if (!detailUser || phoneRevealed) return;
    setRevealingPhone(true);
    try {
      const data = await runWithStepUp(() =>
        apiPost<{ phone: string }>(`/api/admin/users/${detailUser.id}`)
      );
      // 取消 TOTP 时 runWithStepUp 返回 null，手机号保持脱敏。
      if (data === null) return;
      setRevealedPhone(data.phone);
      markPhoneRevealed();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "获取手机号失败");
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
    if (canSecurityWrite) {
      detailMoreItems.push({
        label: "重置密码",
        icon: <KeyRound className="h-3.5 w-3.5" />,
        onClick: () => setResetPasswordOpen(true),
      });
    }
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

  const userColumns: Column<UserItem>[] = [];
  if (canWriteUsers && isOwnerActor) {
    userColumns.push({
      key: "select",
      title: (
        <TableCheckbox
          checked={isAllSelected}
          ref={(el) => {
            if (el) el.indeterminate = isSelectionIndeterminate;
          }}
          onChange={(event) => handleSelectAll(event.target.checked)}
          label="全选"
        />
      ),
      width: "48px",
      render: (_, user) => (
        <TableCheckbox
          checked={selectedIds.has(user.id)}
          onChange={() => userSelection.toggle(user)}
          label={`选择 ${user.nickname || user.phone || user.id}`}
        />
      ),
    });
  }
  userColumns.push(
    {
      key: "nickname",
      title: "用户",
      width: "220px",
      render: (_, user) => (
        <div className="flex items-center gap-3">
          <UserAvatar src={user.avatar} name={user.nickname} size="sm" />
          <span className="truncate">{user.nickname || "未设置"}</span>
        </div>
      ),
    },
    {
      key: "phone",
      title: "手机号",
      width: "150px",
      render: (_, user) => user.phone || "-",
    },
    {
      key: "membershipLevel",
      title: "会员等级",
      width: "120px",
      render: (_, user) =>
        user.membershipLevel && MEMBERSHIP_LEVELS.has(user.membershipLevel) ? (
          <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    {
      key: "status",
      title: "状态",
      width: "100px",
      render: (_, user) => <StatusBadge domain="userStatus" status={user.status} />,
    },
    {
      key: "createdAt",
      title: "注册时间",
      width: "130px",
      render: (_, user) => (
        <span className="text-ink-muted">
          {new Date(user.createdAt).toLocaleDateString("zh-CN")}
        </span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "100px",
      align: "right",
      render: (_, user) => (
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`查看 ${user.nickname || user.phone || "用户"} 详情`}
            onClick={() => openDetail(user.id)}
          >
            <Eye className="h-4 w-4" />
          </Button>
          {canDeleteUsers && isOwnerActor && user.status !== "DELETED" && (
            <Button
              variant="ghost"
              size="sm"
              className="text-status-danger-fg hover:bg-status-danger-soft hover:text-status-danger-fg"
              aria-label={`删除 ${user.nickname || user.phone || "用户"}`}
              onClick={() => requestDeleteUser(user.id, user.nickname || user.phone || user.id)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      ),
    }
  );

  const renderUserMobileCard = (user: UserItem) => (
    <div>
      <div className="flex items-start gap-3">
        {canWriteUsers && isOwnerActor && (
          <label className="-ml-2 flex h-11 w-9 flex-shrink-0 items-center justify-center">
            <TableCheckbox
              checked={selectedIds.has(user.id)}
              onChange={() => userSelection.toggle(user)}
              label={`选择 ${user.nickname || user.phone || user.id}`}
            />
          </label>
        )}
        <UserAvatar src={user.avatar} name={user.nickname} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-ink">{user.nickname || "未设置"}</p>
          <p className="truncate text-xs text-ink-muted">{user.phone || "未绑定手机号"}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <StatusBadge domain="userStatus" status={user.status} />
            {user.membershipLevel && MEMBERSHIP_LEVELS.has(user.membershipLevel) && (
              <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
            )}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
        <span className="text-xs text-ink-muted">
          注册于 {new Date(user.createdAt).toLocaleDateString("zh-CN")}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`查看 ${user.nickname || user.phone || "用户"} 详情`}
            onClick={() => openDetail(user.id)}
          >
            <Eye className="h-4 w-4" />
          </Button>
          {canDeleteUsers && isOwnerActor && user.status !== "DELETED" && (
            <Button
              variant="ghost"
              size="sm"
              className="text-status-danger-fg hover:bg-status-danger-soft hover:text-status-danger-fg"
              aria-label={`删除 ${user.nickname || user.phone || "用户"}`}
              onClick={() => requestDeleteUser(user.id, user.nickname || user.phone || user.id)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );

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

  // 全局操作固定在抽屉底部，长分区滚动时仍可触达
  const detailActions =
    detailUser && (canRestoreDetailUser || detailMoreItems.length > 0) ? (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canRestoreDetailUser && (
          <Button
            size="sm"
            leftIcon={<CheckCircle className="h-4 w-4" />}
            disabled={statusLoading}
            onClick={() => updateUserStatus(detailUser.id, "ACTIVE")}
          >
            恢复正常
          </Button>
        )}
        {detailMoreItems.length > 0 && (
          <Dropdown
            trigger={
              <span className="inline-flex h-8 items-center gap-2 rounded-control border border-line-strong bg-surface px-3 text-sm font-medium text-ink/80 transition-colors hover:bg-surface-muted max-sm:min-h-11">
                更多操作
                <MoreHorizontal className="h-4 w-4" />
              </span>
            }
            triggerAriaLabel="更多操作"
            side="top"
            items={detailMoreItems}
          />
        )}
      </div>
    ) : undefined;

  const detailTabCounts: Partial<Record<DetailTab, number>> = {
    points: detailPoints?.redemptionTotal,
    address: detailAddresses.length,
    spent: detailAdjustmentTotal,
    growth: detailLevelChanges.length,
    login: detailLoginAttempts.length,
  };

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
      tab: "spent" as const,
    })),
    ...(detailPoints?.redemptions ?? []).map((item) => ({
      key: `redemption:${item.id}`,
      at: item.createdAt,
      title: `兑换 ${item.productName}`,
      meta: `${item.points.toLocaleString()} 积分 · ${getStatusLabel("redemption", item.status)}`,
      icon: Gift,
      tab: "points" as const,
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
      tab: "login" as const,
    })),
  ]
    .filter((item) => !Number.isNaN(new Date(item.at).getTime()))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, 6);

  return (
    <PageStack>
      <PageHeader
        title="用户管理"
        description={
          pagination.total > 0
            ? `管理注册用户 · 共 ${pagination.total.toLocaleString("zh-CN")} 位用户`
            : "管理注册用户"
        }
        actions={
          <>
            {canExportUsers && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Download className="h-4 w-4" />}
                onClick={() => setExportOpen(true)}
                loading={exporting}
              >
                {exporting ? "预检中..." : "导出用户数据"}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={fetchUsers}
            >
              刷新
            </Button>
          </>
        }
      />

      {/* 工具栏：搜索 + 筛选保持同一行，避免筛选器堆叠产生大片空白 */}
      <PanelCard padding="sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <AdminSearchInput
            value={search}
            onCommit={(next) => updateParams({ search: next || null })}
            ariaLabel="搜索用户"
            placeholder="搜索用户 ID/完整手机号/昵称..."
            className="md:max-w-sm md:flex-1"
          />

          <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto md:items-center">
            <div className="w-full sm:w-36">
              <Select
                options={[
                  { value: "", label: "全部状态" },
                  ...USER_STATUSES.map((value) => ({
                    value,
                    label: getStatusLabel("userStatus", value),
                  })),
                ]}
                value={status}
                onChange={(e) => updateParams({ status: e.target.value })}
                aria-label="按用户状态筛选"
              />
            </div>
            <div className="w-full sm:w-36">
              <Select
                options={[
                  { value: "", label: "全部等级" },
                  { value: "REGULAR", label: getStatusLabel("membershipLevel", "REGULAR") },
                  { value: "SILVER", label: getStatusLabel("membershipLevel", "SILVER") },
                  { value: "GOLD", label: getStatusLabel("membershipLevel", "GOLD") },
                  { value: "DIAMOND", label: getStatusLabel("membershipLevel", "DIAMOND") },
                ]}
                value={level}
                onChange={(e) => updateParams({ level: e.target.value })}
                aria-label="按会员等级筛选"
              />
            </div>
            {(search || status || level) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  updateParams({ search: null, status: null, level: null });
                }}
                leftIcon={<X className="h-4 w-4" />}
              >
                清除筛选
              </Button>
            )}
          </div>
        </div>
      </PanelCard>

      {/* 批量操作独立一行，避免勾选后把筛选器挤到第二行 */}
      {canWriteUsers && isOwnerActor && selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-subtle px-3 py-2.5">
          <span className="mr-1 text-sm font-medium text-ink">已选 {selectedCount} 项</span>
          <Button
            size="sm"
            variant="outline"
            leftIcon={<CheckCircle className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "ACTIVE" })}
          >
            恢复正常
          </Button>
          <Button
            size="sm"
            variant="warning-outline"
            leftIcon={<Lock className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "SUSPENDED" })}
          >
            冻结
          </Button>
          <Button
            size="sm"
            variant="danger"
            leftIcon={<Ban className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "BANNED" })}
          >
            封禁
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={userSelection.clear}>
            取消选择
          </Button>
        </div>
      )}

      <DataTable
        columns={userColumns}
        data={users}
        loading={loading}
        error={loadError}
        onRetry={fetchUsers}
        rowKey="id"
        stickyFirstColumn
        tableLayout="fixed"
        minWidth="900px"
        emptyText="暂无用户"
        ariaLabel="用户列表"
        onRowClick={(user) => openDetail(user.id)}
        pagination={{
          page: pagination.page,
          pageSize: pagination.pageSize,
          total: pagination.total,
          onChange: (nextPage) => updateParams({ page: String(nextPage) }),
          onPageSizeChange: (size) => updateParams({ pageSize: String(size), page: "1" }),
        }}
        mobileCard={renderUserMobileCard}
      />

      {/* 用户详情抽屉 */}
      <Modal
        open={detailOpen}
        onClose={() => {
          setDetailOpen(false);
          hidePhone();
          closeUserUrl();
        }}
        title="用户详情"
        size="full"
        variant="drawer"
        drawerStyle="floating"
        footer={detailActions}
        mobileFullScreen
      >
        {detailLoading ? (
          <UserDetailSkeleton />
        ) : !detailUser ? (
          <Empty
            icon={<User className="h-8 w-8 text-ink-muted" />}
            title="无法加载用户详情"
            description={detailError || "用户不存在或已被删除"}
            className="py-10"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {detailUserId && (
                  <Button variant="outline" size="sm" onClick={() => openDetail(detailUserId)}>
                    重试
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => setDetailOpen(false)}>
                  关闭
                </Button>
              </div>
            }
          />
        ) : (
          <div className="flex min-h-full flex-col gap-4">
            {/* 用户摘要：身份/状态；全局操作固定在抽屉底部 */}
            <div className="-mx-4 -mt-2 border-b border-line bg-surface-subtle px-4 py-4 sm:-mx-5 sm:px-5 sm:py-5">
              <div className="flex flex-wrap items-start gap-4">
                <UserAvatar src={detailUser.avatar} name={detailUser.nickname} size="lg" />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="max-w-full truncate text-xl font-semibold tracking-tight text-ink">
                      {detailUser.nickname || "未设置昵称"}
                    </h2>
                    <StatusBadge domain="userStatus" status={detailUser.status} />
                    {detailUser.membershipLevel && (
                      <StatusBadge domain="membershipLevel" status={detailUser.membershipLevel} />
                    )}
                    {detailUser.accountDeletion &&
                      !["CANCELLED", "COMPLETED"].includes(detailUser.accountDeletion.status) && (
                        <Badge variant="warning" className="px-1.5 py-0 text-xs">
                          注销申请中
                        </Badge>
                      )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-ink-muted">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                      <Smartphone className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="font-mono text-ink">
                        {revealedPhone || detailUser.phone || "未绑定手机号"}
                      </span>
                      {detailUser.phoneVerified && (
                        <Badge variant="success" className="px-1.5 py-0 text-xs">
                          已验证
                        </Badge>
                      )}
                      {canRevealPhone &&
                        !phoneRevealed &&
                        detailUser.phone &&
                        detailUser.phone.includes("*") && (
                          <Tooltip content="显示完整号码" side="top">
                            <IconButton
                              label="显示完整号码"
                              onClick={() => void revealPhone()}
                              disabled={revealingPhone}
                            >
                              {revealingPhone ? (
                                <Spinner className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </IconButton>
                          </Tooltip>
                        )}
                      {phoneRevealed && (
                        <>
                          <Tooltip content="隐藏完整号码" side="top">
                            <IconButton label="隐藏完整号码" onClick={hidePhone}>
                              <EyeOff className="h-3.5 w-3.5" />
                            </IconButton>
                          </Tooltip>
                          <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                            {Math.floor(phoneRevealRemaining / 60)}:
                            {String(phoneRevealRemaining % 60).padStart(2, "0")}
                          </span>
                        </>
                      )}
                    </span>
                    <span
                      aria-hidden="true"
                      className="hidden h-3.5 w-px bg-line-strong sm:block"
                    />
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="shrink-0 text-xs text-ink-muted">ID</span>
                      <code
                        className="max-w-[18rem] truncate font-mono text-xs"
                        title={detailUser.id}
                      >
                        {detailUser.id}
                      </code>
                      <Tooltip content="复制用户 ID" side="top">
                        <IconButton
                          label="复制用户 ID"
                          onClick={() => void copyText(detailUser.id, "用户 ID")}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </IconButton>
                      </Tooltip>
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 分区导航 + 内容 */}
            <div className="flex flex-col gap-4 lg:flex-1 lg:flex-row lg:items-start lg:gap-0 lg:rounded-card lg:bg-surface-page lg:p-3">
              <div className="shrink-0 lg:sticky lg:top-2 lg:w-44 lg:self-start">
                {/* 移动端用 Select 收敛 9 个分区，避免横向滚动藏入口 */}
                <div className="lg:hidden">
                  <Select
                    aria-label="选择用户详情分区"
                    value={activeDetailTab}
                    onChange={(event) => {
                      if (isDetailTab(event.target.value)) goToTab(event.target.value);
                    }}
                    className="max-sm:min-h-11"
                    options={visibleDetailTabs.map((tab) => ({
                      value: tab.key,
                      label: tab.label,
                    }))}
                  />
                </div>
                <div
                  role="tablist"
                  aria-label="用户详情分区"
                  aria-orientation="vertical"
                  className="scrollbar-hide hidden gap-1 lg:flex lg:flex-col"
                >
                  {visibleDetailTabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = activeDetailTab === tab.key;
                    const count = detailTabCounts[tab.key] ?? 0;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        id={`detail-tab-${tab.key}`}
                        aria-controls={active ? `detail-panel-${tab.key}` : undefined}
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        onClick={() => goToTab(tab.key)}
                        onKeyDown={(event) => handleDetailTabKeyDown(event, visibleDetailTabs)}
                        className={cn(
                          "flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-control px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40",
                          active
                            ? "bg-surface-muted font-medium text-ink"
                            : "text-ink-muted hover:bg-surface-subtle hover:text-ink"
                        )}
                      >
                        <Icon className="h-4 w-4" />
                        <span className="min-w-0 truncate">{tab.label}</span>
                        {count > 0 && (
                          <span className="ml-auto shrink-0 text-xs tabular-nums text-ink-faint">
                            {count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                role="tabpanel"
                ref={panelRef}
                id={`detail-panel-${activeDetailTab}`}
                aria-labelledby={`detail-tab-${activeDetailTab}`}
                className="min-w-0 flex-1 scroll-mt-2 lg:ml-4 lg:min-h-full lg:rounded-card lg:bg-surface lg:p-5 lg:ring-1 lg:ring-line"
              >
                {/* 概览 */}
                {activeDetailTab === "overview" && (
                  <div className="space-y-4">
                    <DetailSection
                      title="关键指标"
                      action={
                        canAdjustPoints ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            leftIcon={<Wallet className="h-3.5 w-3.5" />}
                            onClick={() => {
                              adjustRequestIdRef.current = createClientRequestId();
                              setAdjustOpen(true);
                            }}
                          >
                            调整积分
                          </Button>
                        ) : undefined
                      }
                    >
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <OverviewMetricCard
                          label="累计消费"
                          value={`¥${(detailUser.totalSpent ?? 0).toLocaleString()}`}
                          hint="查看等级成长"
                          icon={<Wallet />}
                          onJump={() => goToTab("growth")}
                        />
                        <OverviewMetricCard
                          label="可用积分"
                          value={detailPoints ? detailPoints.available.toLocaleString() : "—"}
                          hint="查看积分与兑换"
                          icon={<Coins />}
                          onJump={() => goToTab("points")}
                        />
                        <OverviewMetricCard
                          label="累计兑换"
                          value={
                            detailPoints
                              ? `${detailPoints.redemptionTotal.toLocaleString()} 次`
                              : "—"
                          }
                          hint="查看兑换记录"
                          icon={<Gift />}
                          onJump={() => goToTab("points")}
                        />
                        <OverviewMetricCard
                          label="收货地址"
                          value={
                            detailAddresses.length > 0 ? `${detailAddresses.length} 个` : "暂无"
                          }
                          hint="查看收货地址"
                          icon={<MapPin />}
                          onJump={() => goToTab("address")}
                        />
                      </div>
                    </DetailSection>

                    <DetailSection title="活跃信息">
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                        <OverviewFact label="注册时间" icon={<CalendarDays />}>
                          <span className="tabular-nums">{formatDate(detailUser.createdAt)}</span>
                        </OverviewFact>
                        <OverviewFact
                          label="最后登录"
                          icon={<History />}
                          onJump={() => goToTab("login")}
                        >
                          {detailLoginAttempts.find((attempt) => attempt.success)
                            ? formatDate(
                                detailLoginAttempts.find((attempt) => attempt.success)!.createdAt
                              )
                            : "—"}
                        </OverviewFact>
                        <OverviewFact label="注销申请" icon={<UserX />}>
                          {detailUser.accountDeletion
                            ? `${getStatusLabel(
                                "accountDeletion",
                                detailUser.accountDeletion.status
                              )} · ${formatDate(detailUser.accountDeletion.requestedAt)}`
                            : "无"}
                        </OverviewFact>
                        <OverviewFact
                          label="最近等级变更"
                          icon={<Award />}
                          onJump={() => goToTab("growth")}
                        >
                          {detailLevelChanges[0]
                            ? formatDate(detailLevelChanges[0].createdAt)
                            : "—"}
                        </OverviewFact>
                      </div>
                    </DetailSection>

                    <DetailSection
                      title="最近动态"
                      meta={`最近 ${Math.min(6, overviewEvents.length)} 条`}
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
                                onClick={() => goToTab(event.tab)}
                                className="flex w-full items-center gap-3 py-2.5 text-left transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40"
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
                                  className="shrink-0 text-xs tabular-nums text-ink-muted"
                                  title={formatDate(event.at)}
                                >
                                  {formatDate(event.at).slice(5)}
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

                {/* 基本信息 */}
                {activeDetailTab === "basic" && (
                  <div className="space-y-4">
                    <DetailSection
                      title="账号资料"
                      action={
                        canWriteUsers && detailUser.status !== "DELETED" ? (
                          <ProfileCorrectionControl
                            user={detailUser}
                            runWithStepUp={runWithStepUp}
                            onChanged={() => openDetail(detailUser.id, true)}
                          />
                        ) : undefined
                      }
                    >
                      <dl className="grid gap-px overflow-hidden rounded-control border border-line bg-line sm:grid-cols-2">
                        <DetailRow label="性别">
                          {detailUser.gender === "male"
                            ? "男"
                            : detailUser.gender === "female"
                              ? "女"
                              : "未设置"}
                        </DetailRow>
                        <DetailRow label="生日">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>
                              {detailUser.birthday
                                ? new Date(detailUser.birthday).toLocaleDateString("zh-CN", {
                                    timeZone: "UTC",
                                  })
                                : "未设置"}
                            </span>
                            {detailUser.birthdayLocked && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-xs">
                                已锁定
                              </Badge>
                            )}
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
                        </DetailRow>
                        <DetailRow label="注册时间">{formatDate(detailUser.createdAt)}</DetailRow>
                        <DetailRow label="最后更新">{formatDate(detailUser.updatedAt)}</DetailRow>
                        <DetailRow label="微信 UnionID" className="sm:col-span-2">
                          {detailUser.wechatUnionId ? (
                            <div className="flex min-w-0 items-center gap-1.5">
                              <code
                                className="min-w-0 truncate font-mono text-xs text-ink-secondary"
                                title={detailUser.wechatUnionId}
                              >
                                {detailUser.wechatUnionId}
                              </code>
                              <Tooltip content="复制 UnionID" side="top">
                                <IconButton
                                  label="复制微信 UnionID"
                                  onClick={() =>
                                    void copyText(detailUser.wechatUnionId ?? "", "微信 UnionID")
                                  }
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </IconButton>
                              </Tooltip>
                            </div>
                          ) : (
                            <span className="text-ink-muted">未绑定</span>
                          )}
                        </DetailRow>
                      </dl>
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
                        <div className="grid gap-2 sm:grid-cols-2">
                          {detailUser.externalIdentities.map((identity) => {
                            // 小程序渠道无昵称快照：优先显示来源小程序名称（新数据），
                            // 其次平台昵称快照（网页扫码绑定）
                            const identityLabel =
                              identity.clientName || getIdentityNickname(identity.metadata);
                            return (
                              <div
                                key={identity.id}
                                className="flex min-w-0 flex-col rounded-control border border-line p-3"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                      <Badge
                                        variant="outline"
                                        className="shrink-0 px-1.5 py-0 text-xs"
                                      >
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
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setIdentityUnbindTarget({
                                          id: identity.id,
                                          label:
                                            providerLabelMap[identity.provider] ||
                                            identity.provider,
                                        })
                                      }
                                      className="inline-flex min-h-8 shrink-0 items-center rounded px-2 text-xs text-status-danger-fg transition-colors hover:bg-status-danger-soft max-sm:min-h-11"
                                    >
                                      解绑
                                    </button>
                                  )}
                                </div>
                                <div className="mt-2.5 flex min-w-0 items-center gap-1 rounded bg-surface-subtle px-2 py-1.5">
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
                              </div>
                            );
                          })}
                        </div>
                      ) : detailUser.wechatOpenId ? (
                        // 双写过渡期兜底：迁移前历史数据可能仅有旧列
                        <div className="flex min-h-16 items-center gap-2 rounded-control border border-line px-3 py-2.5">
                          <Badge variant="success" className="shrink-0 px-1.5 py-0 text-xs">
                            微信已绑定（历史数据）
                          </Badge>
                          <span className="text-xs text-ink-muted">
                            该账户仅有旧版微信标识，可在绑定后查看完整平台身份。
                          </span>
                        </div>
                      ) : (
                        <div className="flex min-h-16 items-center justify-center rounded-control border border-dashed border-line px-3 py-2.5 text-xs text-ink-muted">
                          未绑定第三方平台
                        </div>
                      )}
                    </DetailSection>
                    {detailUser.status !== "DELETED" &&
                      (canPhoneWrite || canMergeUsers || canSecurityWrite) && (
                        <DetailSection title="账户安全与客服代办">
                          <UserAccountSecurityTools
                            user={detailUser}
                            isOwner={isOwnerActor}
                            canPhoneWrite={canPhoneWrite}
                            canMerge={canMergeUsers}
                            canSecurityWrite={canSecurityWrite}
                            runWithStepUp={runWithStepUp}
                            onChanged={() => openDetail(detailUser.id, true)}
                          />
                        </DetailSection>
                      )}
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

                {/* 授权状态 */}
                {activeDetailTab === "consent" &&
                  (detailUser.status === "DELETED" ? (
                    <Empty
                      title="账号已注销"
                      description="当前授权状态已清理；历史同意证据已去标识化归档。"
                    />
                  ) : (
                    <UserConsentPanel key={detailUser.id} userId={detailUser.id} />
                  ))}

                {activeDetailTab === "points" && (
                  <div className="space-y-4">
                    <DetailMetricHeader
                      label="可用积分"
                      value={detailPoints ? detailPoints.available.toLocaleString() : "—"}
                      description={
                        detailPoints && detailPoints.redemptionTotal > 0
                          ? `累计兑换 ${detailPoints.redemptionTotal} 次`
                          : undefined
                      }
                      action={
                        canAdjustPoints ? (
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Wallet className="h-4 w-4" />}
                            onClick={() => {
                              adjustRequestIdRef.current = createClientRequestId();
                              setAdjustOpen(true);
                            }}
                          >
                            调整积分
                          </Button>
                        ) : undefined
                      }
                    />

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
                        <div className="space-y-2 py-3">
                          {Array.from({ length: 3 }).map((_, index) => (
                            <Skeleton
                              key={index}
                              className="h-10 rounded-control bg-surface-muted"
                            />
                          ))}
                        </div>
                      ) : ledgerItems.length === 0 ? (
                        <Empty title="暂无积分流水" className="py-8" />
                      ) : (
                        <div className="divide-y divide-line">
                          {ledgerItems.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-3 py-3"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium text-ink">
                                  {POINT_TYPE_LABELS[item.type] || item.type}
                                </p>
                                {item.note && (
                                  <p className="mt-0.5 truncate text-xs text-ink-muted">
                                    {item.note}
                                  </p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-3">
                                <span
                                  className={cn(
                                    "text-sm font-medium tabular-nums",
                                    item.amount > 0
                                      ? "text-status-success-fg"
                                      : "text-status-danger-fg"
                                  )}
                                >
                                  {item.amount > 0 ? `+${item.amount}` : item.amount}
                                </span>
                                <span className="text-xs text-ink-muted">
                                  {formatDate(item.createdAt)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {ledgerTotal > 20 && (
                        <div className="border-t border-line py-2">
                          <Pagination
                            page={ledgerPage}
                            pageSize={20}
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
                        detailPoints && detailPoints.redemptionTotal > 0
                          ? `共 ${detailPoints.redemptionTotal} 条，展示最近 ${detailPoints.redemptions.length} 条`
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
                            <div key={r.id} className="py-3">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2">
                                  <p className="truncate text-sm font-medium text-ink">
                                    {r.productName}
                                  </p>
                                  <span className="shrink-0 text-xs text-ink-muted">
                                    {r.points.toLocaleString()} 分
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
                                <span>参考价 ¥{r.priceYuan.toLocaleString()}</span>
                                {r.waybillNo && (
                                  <span>
                                    {r.carrier === "SF" ? "顺丰" : "快递"} · {r.waybillNo}
                                  </span>
                                )}
                              </div>
                              {r.address && (
                                <p className="mt-1 text-xs text-ink-muted">
                                  快照收货：{r.recipient} {r.phone} {r.address}
                                </p>
                              )}
                              {detailUser.status !== "DELETED" && (
                                <RedemptionCorrectionActions
                                  redemption={r}
                                  canReadSensitive={canRevealPhone}
                                  canFulfill={canFulfillRedemptions}
                                  canAfterSales={canAfterSales}
                                  runWithStepUp={runWithStepUp}
                                  onChanged={() => openDetail(detailUser.id, true)}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>
                  </div>
                )}

                {/* 收货地址 */}
                {activeDetailTab === "address" && (
                  <DetailSection
                    title="收货地址"
                    meta={detailAddresses.length > 0 ? `${detailAddresses.length} 条` : undefined}
                  >
                    {detailUser.status === "DELETED" ? (
                      <Empty title="已注销账户地址不可修改" className="py-8" />
                    ) : canWriteUsers ? (
                      <AddressCorrectionPanel
                        userId={detailUser.id}
                        addresses={detailAddresses}
                        canReadSensitive={canRevealPhone}
                        runWithStepUp={runWithStepUp}
                        onChanged={() => openDetail(detailUser.id, true)}
                      />
                    ) : detailAddresses.length === 0 ? (
                      <Empty title="暂无收货地址" className="py-8" />
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {detailAddresses.map((a) => (
                          <div
                            key={a.id}
                            className="flex min-w-0 flex-col rounded-control border border-line p-3"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-medium text-ink">{a.recipient}</p>
                              <span className="text-xs text-ink-muted">{a.phone}</span>
                              {a.isDefault && (
                                <span className="rounded bg-brand-primary/10 px-1.5 py-0.5 text-xs text-brand-primary">
                                  默认
                                </span>
                              )}
                            </div>
                            <p className="mt-2 text-xs leading-5 text-ink-secondary">
                              {a.region} {a.detail}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </DetailSection>
                )}

                {/* 消费记录 */}
                {activeDetailTab === "spent" && (
                  <DetailSection
                    title="消费补录记录"
                    meta={
                      detailAdjustmentTotal > 0
                        ? `共 ${detailAdjustmentTotal} 条，展示最近 ${detailAdjustments.length} 条`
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
                          <div key={a.id} className="py-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex min-w-0 items-center gap-2">
                                <p className="truncate font-mono text-sm text-ink">{a.orderNo}</p>
                                <span className="shrink-0 text-xs text-ink-muted">
                                  {SPENT_CHANNEL_LABELS[
                                    a.channel as keyof typeof SPENT_CHANNEL_LABELS
                                  ] ?? a.channel}
                                </span>
                                {a.source === "ADMIN" && (
                                  <Badge variant="warning" className="shrink-0 text-xs">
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
                )}

                {/* 等级成长 */}
                {activeDetailTab === "growth" && (
                  <div className="space-y-4">
                    <DetailSection title="等级概览">
                      <dl className="grid gap-px overflow-hidden rounded-control border border-line bg-line sm:grid-cols-2">
                        <DetailRow label="会员等级">
                          {detailUser.membershipLevel &&
                          MEMBERSHIP_LEVELS.has(detailUser.membershipLevel) ? (
                            <StatusBadge
                              domain="membershipLevel"
                              status={detailUser.membershipLevel}
                            />
                          ) : (
                            <span className="text-ink-muted">未设置</span>
                          )}
                        </DetailRow>
                        <DetailRow label="累计消费">
                          <span className="font-medium tabular-nums">
                            {detailUser.totalSpent != null
                              ? `¥${detailUser.totalSpent.toLocaleString()}`
                              : "¥0"}
                          </span>
                        </DetailRow>
                        <DetailRow label="银卡激活时间">
                          {detailUser.silverActivatedAt
                            ? formatDate(detailUser.silverActivatedAt)
                            : "—"}
                        </DetailRow>
                        <DetailRow label="金卡激活时间">
                          {detailUser.goldActivatedAt
                            ? formatDate(detailUser.goldActivatedAt)
                            : "—"}
                        </DetailRow>
                        <DetailRow label="钻石卡激活时间">
                          {detailUser.diamondActivatedAt
                            ? formatDate(detailUser.diamondActivatedAt)
                            : "—"}
                        </DetailRow>
                        <DetailRow label="最近等级变更">
                          {detailLevelChanges[0]
                            ? formatDate(detailLevelChanges[0].createdAt)
                            : "—"}
                        </DetailRow>
                      </dl>
                      <p className="mt-4 border-t border-line pt-3 text-xs text-ink-muted">
                        激活时间为首次达到该等级的时间（等级按累计消费实时判定，可升可降）
                      </p>
                    </DetailSection>

                    <DetailSection title="等级变更轨迹" bodyClassName="p-0">
                      {detailLevelChanges.length === 0 ? (
                        <Empty
                          title="暂无等级变更记录"
                          description="注册即为当前等级"
                          className="py-8"
                        />
                      ) : (
                        <div className="divide-y divide-line">
                          {detailLevelChanges.map((c) => (
                            <div
                              key={c.id}
                              className="flex flex-wrap items-center justify-between gap-2 py-3"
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
                              <span className="shrink-0 text-xs text-ink-muted">
                                {formatDate(c.createdAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </DetailSection>
                  </div>
                )}

                {/* 登录历史 */}
                {activeDetailTab === "login" && (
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
                              <div key={a.id} className="py-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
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
                                      <Badge variant="danger" className="px-1.5 py-0 text-xs">
                                        {a.reason || "失败"}
                                      </Badge>
                                    )}
                                    {a.clientId && (
                                      <span className="truncate text-xs text-ink-muted">
                                        {a.clientId}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-3 text-xs text-ink-muted">
                                    {a.ipAddress && (
                                      <span className="font-mono">{a.ipAddress}</span>
                                    )}
                                    <span>{formatDate(a.createdAt)}</span>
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
                )}
              </div>
            </div>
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
            个月有效期，可参与兑礼与过期清理），负数为扣减（直接冲减可用积分，可为负）。
            操作将写入审计日志，请填写可追溯的原因。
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
          <div>
            <label htmlFor="adjust-note" className="mb-1 block text-sm font-medium text-ink/80">
              调整原因<span className="ml-0.5 text-status-danger-fg">*</span>
            </label>
            <textarea
              id="adjust-note"
              value={adjustNote}
              onChange={(e) => setAdjustNote(e.target.value)}
              rows={3}
              maxLength={200}
              placeholder="如：客服补偿 / 退款冲正 / 活动奖励"
              className="w-full resize-y rounded-control border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-brand-primary focus:outline-none focus:ring-3 focus:ring-brand-primary"
            />
          </div>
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
          <label className="flex cursor-pointer items-start gap-3 rounded-control border border-status-warning-line bg-status-warning-soft p-4">
            <input
              type="checkbox"
              checked={tempPasswordSaved}
              onChange={(e) => setTempPasswordSaved(e.target.checked)}
              className="mt-0.5"
            />
            <div>
              <p className="text-sm font-medium text-status-warning-strong">我已安全保存临时密码</p>
              <p className="mt-0.5 text-xs text-status-warning-fg">
                临时密码仅显示一次，关闭后无法再次查看。
              </p>
            </div>
          </label>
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

      {/* 批量状态变更确认 */}
      <ConfirmDialog
        open={!!batchTarget}
        onClose={() => {
          setBatchTarget(null);
          setBatchReason("");
        }}
        onConfirm={confirmBatchChange}
        title="批量修改用户状态"
        type={batchTarget?.status === "BANNED" ? "danger" : "warning"}
        description={
          batchTarget
            ? `确定要将选中的 ${selectedCount} 个用户状态设置为「${getStatusLabel("userStatus", batchTarget.status)}」吗？${userStatusDescriptions[batchTarget.status]}`
            : ""
        }
        confirmText={`确认${batchTarget ? getStatusLabel("userStatus", batchTarget.status) : ""}`}
        confirmDisabled={batchReason.trim().length < 2}
        loading={batchLoading}
      >
        <Input
          label="变更原因 / 工单号（必填）"
          value={batchReason}
          maxLength={200}
          onChange={(event) => setBatchReason(event.target.value)}
        />
      </ConfirmDialog>

      {/* 删除用户确认 */}
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteUser}
        title="删除用户"
        description={
          deleteTarget
            ? `确定要删除用户「${deleteTarget.label}」吗？该操作将封禁账号并匿名化个人数据，不可恢复。`
            : ""
        }
        type="danger"
        confirmText="确认删除"
        confirmDisabled={
          deleteReason.trim().length < 2 || deletePreflight?.userId !== deleteTarget?.id
        }
        loading={deleteLoading}
      >
        {deletePreflightError ? (
          <Alert
            tone="danger"
            density="sm"
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  deleteTarget && requestDeleteUser(deleteTarget.id, deleteTarget.label)
                }
              >
                重试预检
              </Button>
            }
          >
            资产预检失败，不能执行删除。
          </Alert>
        ) : deletePreflight ? (
          <Alert tone="warning" density="sm" icon={null} role="status" bodyClassName="space-y-1">
            <p>
              剩余积分 {deletePreflight.pointsAvailable}；待履约{" "}
              {deletePreflight.pendingRedemptions} 笔；进行中售后 {deletePreflight.activeAfterSales}{" "}
              笔。
            </p>
            <p>
              外部身份 {deletePreflight.externalIdentities} 个；累计消费 ¥
              {deletePreflight.totalSpent.toLocaleString()}。
            </p>
            {(deletePreflight.independentRecords.contactMessages > 0 ||
              deletePreflight.independentRecords.jobApplications > 0) && (
              <p>
                同手机号另有留言 {deletePreflight.independentRecords.contactMessages} 条、简历{" "}
                {deletePreflight.independentRecords.jobApplications}{" "}
                份；这些记录不会在账号注销时自动删除。
              </p>
            )}
          </Alert>
        ) : (
          <p className="text-xs text-ink-muted">正在核对积分、兑换、售后和关联数据...</p>
        )}
        <Input
          label="删除原因 / 工单号（必填）"
          value={deleteReason}
          maxLength={200}
          onChange={(event) => setDeleteReason(event.target.value)}
          placeholder="如：用户申请注销 / GDPR-20261110-01"
        />
      </ConfirmDialog>

      <UserExportDialog
        open={exportOpen}
        total={pagination.total}
        canReadSensitive={canRevealPhone}
        canReadAdvisor={canReadAdvisorOverview}
        canReadAdvisorReport={canReadAdvisorReport}
        loading={exporting}
        onClose={() => setExportOpen(false)}
        onConfirm={startExport}
      />

      {/* 资金类操作二次验证 */}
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
    </PageStack>
  );
}

export default function AdminUsersPage() {
  return (
    <RequirePermission permission="users:read">
      <AdminUsersContent />
    </RequirePermission>
  );
}
