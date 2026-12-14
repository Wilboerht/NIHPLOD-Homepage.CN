/**
 * 统一格式化工具（管理端共用，避免各页重复实现导致显示不一致）
 */

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// 站点面向中国用户，固定时区避免服务端（UTC）与浏览器时区不一致导致 hydration 差异
const SITE_TIME_ZONE = "Asia/Shanghai";

/** 2026-09-26 */
export function formatDate(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  return date.toLocaleDateString("zh-CN", { timeZone: SITE_TIME_ZONE });
}

/** 2026/09/26 14:30 */
export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  return date.toLocaleDateString("zh-CN", {
    timeZone: SITE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 2026/09/26 14:30:05（审计日志用） */
export function formatDateTimeSeconds(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  return date.toLocaleDateString("zh-CN", {
    timeZone: SITE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** 2026-09-26（数字补零，后台表格用） */
export function formatDateNumeric(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 09-26 14:30（子站看板用短时间） */
export function formatMonthDayTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 2026-09-26 14:30（数字补零，后台表格用） */
export function formatDateTimeNumeric(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

/** 相对时间：刚刚 / x 分钟前 / x 小时前 / x 天前 / 具体日期 */
export function formatRelativeTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return "-";
  const diffMs = Date.now() - date.getTime();
  const diffMinutes = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMinutes < 1) return "刚刚";
  if (diffMinutes < 60) return `${diffMinutes}分钟前`;
  if (diffHours < 24) return `${diffHours}小时前`;
  if (diffDays < 7) return `${diffDays}天前`;
  return date.toLocaleDateString("zh-CN", { timeZone: SITE_TIME_ZONE });
}

/** 手机号展示空格分组（187 2140 0154）；脱敏号码（含 *）原样返回 */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  if (!phone) return "";
  if (phone.includes("*")) return phone;
  const digits = phone.replace(/[\s-]/g, "");
  return /^\d{11}$/.test(digits)
    ? `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`
    : phone;
}
