/**
 * 会员等级共享元信息
 * 用户端 / 管理端统一引用，避免散落的等级文案判断
 *
 * 等级体系（2026-09 四档）：
 * - 非会员 GUEST：未注册用户（仅展示概念，不入库）
 * - 普通会员 REGULAR：完成注册
 * - 银卡会员 SILVER：官方店铺累计消费满 ¥1,000
 * - 金卡会员 GOLD：累计消费满 ¥5,000
 * - 钻石卡会员 DIAMOND：累计消费满 ¥10,000
 *
 * 等级无固定到期日、按累计净消费实时判定（可升可降）；
 * 权益跟随当前等级，肌肤档案按隐私政策留存（完整报告最近 10 份且最长 365 天，更早报告脱敏统计摘要最长 3 年）。
 */
import type { MembershipLevel } from "@/generated/prisma/client";

export interface LevelMeta {
  label: string;
}

export const LEVEL_META: Record<MembershipLevel, LevelMeta> = {
  REGULAR: { label: "普通会员" },
  SILVER: { label: "银卡会员" },
  GOLD: { label: "金卡会员" },
  DIAMOND: { label: "钻石卡会员" },
};

/** 非会员（未注册）仅展示用 */
export const GUEST_META: LevelMeta = { label: "非会员" };

/** 历史等级值归一化：ADVANCED 为历史金卡，统一按 GOLD 处理 */
export function normalizeMembershipLevel(level: string | null | undefined): MembershipLevel | null {
  if (!level) return null;
  if (level === "ADVANCED") return "GOLD";
  return level in LEVEL_META ? (level as MembershipLevel) : null;
}

export function levelMeta(level: string | null | undefined): LevelMeta {
  if (!level) return GUEST_META;
  const normalized = normalizeMembershipLevel(level);
  return normalized ? LEVEL_META[normalized] : GUEST_META;
}

/** 等级展示文案，如 "金卡会员" */
export function levelDisplay(level: string | null | undefined): string {
  return levelMeta(level).label;
}

// ============================================
// 等级判级阈值（唯一权威来源）
// 判级（lib/points.ts calculateLevel）与前台展示（lib/membership-view.ts）
// 共用此常量；修改门槛需发版，管理端不可修改。
// ============================================

/** 等级顺序（由低到高），判级遍历与展示排序共用 */
export const MEMBERSHIP_LEVELS: MembershipLevel[] = ["REGULAR", "SILVER", "GOLD", "DIAMOND"];

/** 各档最低累计消费额（元），判级唯一依据 */
export const LEVEL_THRESHOLDS: Record<MembershipLevel, number> = {
  REGULAR: 0,
  SILVER: 1000,
  GOLD: 5000,
  DIAMOND: 10000,
};

// ============================================
// 积分规则（所有等级累积积分；兑礼仅银卡及以上，账本在官网，兑礼在商城）
// ============================================

/** 消费积分比例：每消费多少元发放 1 积分（当前 1:1） */
export const POINT_EARN_YUAN_PER_POINT = 1;

/** 积分兑礼率（1 积分可兑价值）：普通档不开放兑礼（null），仅累积积分 */
export const POINT_REDEEM_RATES: Record<MembershipLevel, number | null> = {
  REGULAR: null,
  SILVER: 1,
  GOLD: 1.3,
  DIAMOND: 1.5,
};

/** 生日积分（每年一次，按生日当天当前等级发放） */
export const BIRTHDAY_POINTS: Record<MembershipLevel, number> = {
  REGULAR: 0,
  SILVER: 50,
  GOLD: 100,
  DIAMOND: 200,
};

// ============================================
// 等级权益配置（代码唯一来源）
// 展示名称/权益文案/门槛均在此维护；不在后台提供运行时覆盖，避免配置漂移。
// ============================================

export interface LevelBenefitItem {
  icon: string;
  title: string;
  desc: string;
}

export interface LevelDefaultBenefit {
  level: MembershipLevel;
  name: string;
  nameEn: string;
  icon: string;
  minSpent: number;
  maxSpent: number | null;
  benefits: LevelBenefitItem[];
  colorClass: string;
}

export const LEVEL_DEFAULT_BENEFITS: Record<MembershipLevel, LevelDefaultBenefit> = {
  REGULAR: {
    level: "REGULAR",
    name: "普通会员",
    nameEn: "Regular",
    icon: "",
    minSpent: LEVEL_THRESHOLDS.REGULAR,
    maxSpent: LEVEL_THRESHOLDS.SILVER - 1,
    benefits: [
      { icon: "", title: "测肤体验", desc: "注册即享 10 次 AI 测肤体验机会" },
      { icon: "", title: "消费积分", desc: "消费 1 元 = 1 积分，升级银卡会员解锁积分兑礼" },
      { icon: "", title: "会员升级", desc: "官方店铺累计消费满 ¥1,000 升级银卡会员" },
    ],
    colorClass: "text-slate-400",
  },
  SILVER: {
    level: "SILVER",
    name: "银卡会员",
    nameEn: "Silver",
    icon: "",
    minSpent: LEVEL_THRESHOLDS.SILVER,
    maxSpent: LEVEL_THRESHOLDS.GOLD - 1,
    benefits: [
      {
        icon: "",
        title: "测肤加赠",
        desc: "每满 ¥1,000 加 20 次测肤，每日最多使用 10 次（银卡档有效）",
      },
      {
        icon: "",
        title: "肌肤档案留存",
        desc: "完整报告保留最近 10 份、最长 365 天；脱敏统计摘要最长 3 年",
      },
      { icon: "", title: "专属 AI 护肤顾问", desc: "仅提供专属 AI 护肤顾问服务" },
      { icon: "", title: "积分兑礼", desc: "消费 1 元 = 1 积分，兑礼 1:1" },
      { icon: "", title: "生日礼遇", desc: "生日当天赠 50 积分" },
    ],
    colorClass: "text-stone-500",
  },
  GOLD: {
    level: "GOLD",
    name: "金卡会员",
    nameEn: "Gold",
    icon: "",
    minSpent: LEVEL_THRESHOLDS.GOLD,
    maxSpent: LEVEL_THRESHOLDS.DIAMOND - 1,
    benefits: [
      { icon: "", title: "不限次测肤", desc: "测肤次数不限，每日上限 10 次" },
      {
        icon: "",
        title: "肌肤档案留存",
        desc: "完整报告保留最近 10 份、最长 365 天；脱敏统计摘要最长 3 年",
      },
      { icon: "", title: "专属 AI 护肤顾问", desc: "仅提供专属 AI 护肤顾问服务" },
      { icon: "", title: "积分兑礼", desc: "消费 1 元 = 1 积分，兑礼 1:1.3" },
      { icon: "", title: "生日礼遇", desc: "生日当天赠 100 积分" },
    ],
    colorClass: "text-amber-600",
  },
  DIAMOND: {
    level: "DIAMOND",
    name: "钻石卡会员",
    nameEn: "Diamond",
    icon: "",
    minSpent: LEVEL_THRESHOLDS.DIAMOND,
    maxSpent: null,
    benefits: [
      { icon: "", title: "不限次测肤", desc: "测肤次数不限，每日上限 10 次" },
      {
        icon: "",
        title: "肌肤档案留存",
        desc: "完整报告保留最近 10 份、最长 365 天；脱敏统计摘要最长 3 年",
      },
      { icon: "", title: "专属 AI 护肤顾问", desc: "提供专属 AI 护肤顾问服务" },
      {
        icon: "",
        title: "人工专属护肤顾问",
        desc: "钻石卡可转接人工专属护肤顾问（工作日 10:30–18:00）",
      },
      { icon: "", title: "积分兑礼", desc: "消费 1 元 = 1 积分，兑礼 1:1.5" },
      { icon: "", title: "生日礼遇", desc: "生日当天赠 200 积分" },
    ],
    colorClass: "text-indigo-500",
  },
};
