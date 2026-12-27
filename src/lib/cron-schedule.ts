/**
 * 轻量 cron 表达式匹配工具（5 字段：分 时 日 月 周）。
 * 用于外部调度器批量入口按到期时间筛选任务，避免每分钟重复执行日/周任务。
 */

interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

const parsedCache = new Map<string, CronFields>();
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function expandField(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) continue;
    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [startRaw, endRaw] = rangePart.split("-");
        start = Number(startRaw);
        end = Number(endRaw);
      } else {
        start = Number(rangePart);
        end = stepPart ? max : start;
      }
    }
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      continue;
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

function parseCronExpression(expression: string): CronFields | null {
  const cached = parsedCache.get(expression);
  if (cached) return cached;
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const fields: CronFields = {
    minutes: expandField(minute, 0, 59),
    hours: expandField(hour, 0, 23),
    daysOfMonth: expandField(dayOfMonth, 1, 31),
    months: expandField(month, 1, 12),
    daysOfWeek: expandField(dayOfWeek, 0, 6),
  };
  if (
    fields.minutes.size === 0 ||
    fields.hours.size === 0 ||
    fields.daysOfMonth.size === 0 ||
    fields.months.size === 0 ||
    fields.daysOfWeek.size === 0
  ) {
    return null;
  }
  parsedCache.set(expression, fields);
  return fields;
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

export function resolveCronTimeZone(): string {
  return process.env.CRON_TIMEZONE || "Asia/Shanghai";
}

export function cronExpressionMatches(
  date: Date,
  expression: string,
  timeZone = resolveCronTimeZone()
): boolean {
  const fields = parseCronExpression(expression);
  if (!fields) return false;
  const parts = getFormatter(timeZone).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  if (![year, month, day, hour, minute].every(Number.isFinite)) return false;
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (
    fields.minutes.has(minute) &&
    fields.hours.has(hour) &&
    fields.daysOfMonth.has(day) &&
    fields.months.has(month) &&
    fields.daysOfWeek.has(dayOfWeek)
  );
}

/**
 * 返回 [now - lookbackMinutes, now] 内最近一次到期时刻；按分钟边界对齐。
 * 没有命中返回 null。
 */
export function findLatestCronMatch(
  now: Date,
  expression: string,
  timeZone = resolveCronTimeZone(),
  lookbackMinutes = 15
): Date | null {
  const stepMs = 60 * 1000;
  const currentMinuteStart = new Date(Math.floor(now.getTime() / stepMs) * stepMs);
  for (let offset = 0; offset <= lookbackMinutes; offset++) {
    const candidate = new Date(currentMinuteStart.getTime() - offset * stepMs);
    if (cronExpressionMatches(candidate, expression, timeZone)) return candidate;
  }
  return null;
}
