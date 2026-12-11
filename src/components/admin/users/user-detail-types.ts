import {
  Award,
  LayoutDashboard,
  Lock,
  Sparkles,
  User,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export const USER_STATUSES = ["ACTIVE", "SUSPENDED", "BANNED", "DELETED"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const userStatusDescriptions: Record<UserStatus, string> = {
  ACTIVE: "账号可正常登录和使用",
  SUSPENDED: "账号暂时无法登录，可解冻恢复",
  BANNED: "长期封禁，用户不能自助恢复；非 super admin 解封需 owner 审批",
  DELETED: "账号已注销并匿名化，不可恢复",
};

export const MEMBERSHIP_LEVELS = new Set(["REGULAR", "SILVER", "GOLD", "DIAMOND"]);

export type DetailTab =
  | "overview"
  | "account"
  | "assets"
  | "growth"
  | "advisor"
  | "advisor-profile";

export const DETAIL_TABS: { key: DetailTab; label: string; icon: LucideIcon }[] = [
  { key: "overview", label: "概览", icon: LayoutDashboard },
  { key: "account", label: "账户", icon: User },
  { key: "assets", label: "积分与资产", icon: Wallet },
  { key: "growth", label: "消费与成长", icon: Award },
  { key: "advisor", label: "测肤档案", icon: Sparkles },
  { key: "advisor-profile", label: "顾问画像", icon: Lock },
];

/** 合并分区前的旧 key：分享/收藏的 ?tab= 深链仍能落到对应分区。 */
const LEGACY_DETAIL_TAB_MAP: Record<string, DetailTab> = {
  basic: "account",
  consent: "account",
  login: "account",
  points: "assets",
  address: "assets",
  spent: "growth",
};

export function resolveDetailTab(value: string | null): DetailTab {
  if (!value) return "overview";
  if (DETAIL_TABS.some((tab) => tab.key === value)) return value as DetailTab;
  return LEGACY_DETAIL_TAB_MAP[value] ?? "overview";
}

export interface DeletePreflight {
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

export interface UserDetail {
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
  externalIdentities?: {
    id: string;
    provider: string;
    subjectId: string;
    unionId: string | null;
    metadata: unknown;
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

export interface LoginAttemptItem {
  id: string;
  type: string;
  success: boolean;
  reason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  clientId: string | null;
  createdAt: string;
}

export const LOGIN_TYPE_LABELS: Record<string, string> = {
  password: "密码登录",
  sms: "验证码登录",
  admin: "管理员登录",
  wechat: "微信登录",
  douyin: "抖音登录",
};

export interface RedemptionDetailItem {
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

export interface UserDetailPoints {
  available: number;
  redemptions: RedemptionDetailItem[];
  redemptionTotal: number;
}

export interface AddressItem {
  id: string;
  recipient: string;
  phone: string;
  region: string;
  detail: string;
  isDefault: boolean;
  createdAt: string;
}

export interface SpentAdjustmentItem {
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

export interface LevelChangeItem {
  id: string;
  fromLevel: string;
  toLevel: string;
  note: string | null;
  createdAt: string;
}

export interface PointLedgerItem {
  id: string;
  type: string;
  amount: number;
  remaining: number | null;
  note: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export const POINT_TYPE_LABELS: Record<string, string> = {
  CONSUME: "消费获得",
  REFUND: "退款冲正",
  BIRTHDAY: "生日礼遇",
  CHECKIN: "打卡奖励",
  REDEEM: "积分兑礼",
  REDEEM_REFUND: "兑换撤销退分",
  EXPIRE: "积分过期",
  ADJUST: "人工调整",
};

export const providerLabelMap: Record<string, string> = {
  wechat_open: "微信开放平台",
  wechat_mp: "微信服务号",
  wechat_miniprogram: "微信小程序",
  douyin: "抖音",
};

export function getIdentityNickname(metadata: unknown): string | null {
  if (metadata && typeof metadata === "object" && "nickname" in metadata) {
    const nickname = (metadata as { nickname?: unknown }).nickname;
    return typeof nickname === "string" && nickname ? nickname : null;
  }
  return null;
}
