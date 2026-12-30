export interface AdvisorHumanServiceInfo {
  open: boolean;
  label: string;
  nextOpenLabel: string;
  weekday: string;
}

const DEFAULT_TIMEZONE = "Asia/Shanghai";
const DEFAULT_START = "10:30";
const DEFAULT_END = "18:00";
const DEFAULT_WEEKDAYS = "1-5";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const WEEKDAY_SHORT: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseClock(value: string | undefined, fallback: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value || "").trim());
  if (!match) {
    const fallbackMatch = /^(\d{1,2}):(\d{2})$/.exec(fallback)!;
    return { hour: Number(fallbackMatch[1]), minute: Number(fallbackMatch[2]) };
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    const fallbackMatch = /^(\d{1,2}):(\d{2})$/.exec(fallback)!;
    return { hour: Number(fallbackMatch[1]), minute: Number(fallbackMatch[2]) };
  }
  return { hour, minute };
}

function parseWeekdays(value: string | undefined): Set<number> {
  const raw = (value || DEFAULT_WEEKDAYS).trim();
  const days = new Set<number>();
  for (const part of raw.split(",")) {
    const range = /^([0-6])-([0-6])$/.exec(part.trim());
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (start <= end) {
        for (let day = start; day <= end; day += 1) days.add(day);
      }
      continue;
    }
    if (/^[0-6]$/.test(part.trim())) days.add(Number(part.trim()));
  }
  return days.size > 0 ? days : new Set([1, 2, 3, 4, 5]);
}

function parseDateSet(value: string | undefined): Set<string> {
  const dates = new Set<string>();
  for (const item of (value || "").split(/[,;]/)) {
    const date = item.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
  }
  return dates;
}

function clockText(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function weekdayLabel(days: Set<number>): string {
  if (days.size === 5 && [1, 2, 3, 4, 5].every((day) => days.has(day))) {
    return "工作日";
  }
  return [...days].sort((a, b) => a - b).map((day) => WEEKDAY_LABELS[day]).join("、");
}

function zonedParts(
  now: Date,
  timeZone: string
): { weekday: number; hour: number; minute: number; date: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const values: Record<string, string> = {};
    for (const part of parts) values[part.type] = part.value;
    const weekday = WEEKDAY_SHORT[values.weekday] ?? now.getUTCDay();
    const hour = Number(values.hour) % 24;
    const minute = Number(values.minute);
    return {
      weekday,
      hour,
      minute,
      date: `${values.year}-${values.month}-${values.day}`,
    };
  } catch {
    const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    return {
      weekday: shifted.getUTCDay(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      date: shifted.toISOString().slice(0, 10),
    };
  }
}

export function getAdvisorHumanServiceInfo(now = new Date()): AdvisorHumanServiceInfo {
  const timeZone = process.env.ADVISOR_HUMAN_SERVICE_TIMEZONE || DEFAULT_TIMEZONE;
  const start = parseClock(process.env.ADVISOR_HUMAN_SERVICE_START, DEFAULT_START);
  const end = parseClock(process.env.ADVISOR_HUMAN_SERVICE_END, DEFAULT_END);
  const days = parseWeekdays(process.env.ADVISOR_HUMAN_SERVICE_WEEKDAYS);
  const holidays = parseDateSet(process.env.ADVISOR_HUMAN_SERVICE_HOLIDAYS);
  const workdayOverrides = parseDateSet(
    process.env.ADVISOR_HUMAN_SERVICE_WORKDAY_OVERRIDES
  );
  const parts = zonedParts(now, timeZone);
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;
  const currentMinutes = parts.hour * 60 + parts.minute;
  const isHoliday = holidays.has(parts.date);
  const isWorkday = days.has(parts.weekday) || workdayOverrides.has(parts.date);
  const open =
    !isHoliday &&
    isWorkday &&
    startMinutes < endMinutes &&
    currentMinutes >= startMinutes &&
    currentMinutes < endMinutes;
  const label = `${weekdayLabel(days)} ${clockText(start.hour, start.minute)}–${clockText(
    end.hour,
    end.minute
  )}`;

  return {
    open,
    label,
    nextOpenLabel: open ? "当前服务中" : `下个服务时段（${label}）`,
    weekday: WEEKDAY_LABELS[parts.weekday],
  };
}

export function isAdvisorHumanServiceOpen(now = new Date()): boolean {
  return getAdvisorHumanServiceInfo(now).open;
}

/**
 * 返回“今天”人工服务时段的开始时刻；非服务日/节假日返回 null。
 * 用于客服 SLA 自动恢复 AI 时按服务时段计算等待，避免把非服务时间的留言提前清掉。
 */
export function getAdvisorHumanServiceOpenStart(now = new Date()): Date | null {
  const timeZone = process.env.ADVISOR_HUMAN_SERVICE_TIMEZONE || DEFAULT_TIMEZONE;
  const start = parseClock(process.env.ADVISOR_HUMAN_SERVICE_START, DEFAULT_START);
  const end = parseClock(process.env.ADVISOR_HUMAN_SERVICE_END, DEFAULT_END);
  const days = parseWeekdays(process.env.ADVISOR_HUMAN_SERVICE_WEEKDAYS);
  const holidays = parseDateSet(process.env.ADVISOR_HUMAN_SERVICE_HOLIDAYS);
  const workdayOverrides = parseDateSet(
    process.env.ADVISOR_HUMAN_SERVICE_WORKDAY_OVERRIDES
  );
  const parts = zonedParts(now, timeZone);
  if (holidays.has(parts.date)) return null;
  const isWorkday = days.has(parts.weekday) || workdayOverrides.has(parts.date);
  if (!isWorkday) return null;
  const startMinutes = start.hour * 60 + start.minute;
  if (startMinutes >= end.hour * 60 + end.minute) return null;
  const currentMinutes = parts.hour * 60 + parts.minute;
  // 同一时区内按分钟差反推开始时刻（Asia/Shanghai 无夏令时）
  return new Date(now.getTime() - (currentMinutes - startMinutes) * 60 * 1000);
}
