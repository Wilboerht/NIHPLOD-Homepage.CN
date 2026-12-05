"use client";

import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCw } from "lucide-react";
import type { AdminActivity, AdminActivityMetricKey } from "@/lib/admin-stats-data";
import { cn } from "@/lib/utils";

const METRIC_COLOR: Record<AdminActivityMetricKey, string> = {
  users: "var(--chart-1)",
  actions: "var(--chart-4)",
  messages: "var(--chart-5)",
};

const METRIC_DESCRIPTION: Record<AdminActivityMetricKey, string> = {
  users: "每天新增的注册用户数；颜色越深表示当天越多。",
  actions: "每天管理员/系统写下的审计操作数；颜色越深表示当天越多。",
  messages: "每天新增的留言数；颜色越深表示当天越多。",
};

const WEEKDAYS = ["一", "", "三", "", "五", "", "日"];
const CELL = 12;
const GAP = 3;

type DayCell = {
  date: string;
  inRange: boolean;
  value: number;
  level: number;
};

type Week = { days: DayCell[]; month?: string };

function parseDay(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;
}

function addDays(date: Date, amount: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function startOfWeek(date: Date): Date {
  const next = new Date(date);
  next.setDate(next.getDate() - ((next.getDay() + 6) % 7));
  return next;
}

function levelOf(value: number, thresholds: number[]): number {
  if (value <= 0) return 0;
  if (value <= thresholds[0]) return 1;
  if (value <= thresholds[1]) return 2;
  if (value <= thresholds[2]) return 3;
  return 4;
}

function thresholdsFor(values: number[]): number[] {
  if (values.length === 0) return [1, 2, 3, 4];
  const sorted = [...values].sort((a, b) => a - b);
  const at = (percent: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(percent * sorted.length))];
  return [at(0.25), at(0.5), at(0.75), at(0.9)];
}

function buildWeeks(startKey: string, endKey: string): Week[] {
  const start = parseDay(startKey);
  const end = parseDay(endKey);
  const gridStart = startOfWeek(start);
  const gridEnd = addDays(startOfWeek(end), 6);
  const weeks: Week[] = [];
  let cursor = gridStart;
  while (cursor <= gridEnd) {
    const cells: DayCell[] = [];
    for (let index = 0; index < 7; index += 1) {
      const date = addDays(cursor, index);
      const key = dayKey(date);
      const inRange = date >= start && date <= end;
      cells.push({ date: key, inRange, value: 0, level: 0 });
    }
    weeks.push({ days: cells });
    cursor = addDays(cursor, 7);
  }
  const monthRanges = new Map<string, { first: number; last: number }>();
  weeks.forEach((week, index) => {
    const first = week.days.find((day) => day.inRange);
    if (!first) return;
    const date = parseDay(first.date);
    const key = `${date.getFullYear()}-${date.getMonth()}`;
    const existing = monthRanges.get(key);
    if (existing) existing.last = index;
    else monthRanges.set(key, { first: index, last: index });
  });
  for (const [key, range] of monthRanges) {
    if (range.last - range.first < 1) continue;
    const [, month] = key.split("-").map(Number);
    weeks[range.first].month = `${month + 1}月`;
  }
  return weeks;
}

function smoothLine(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${points[0].x.toFixed(2)},${points[0].y.toFixed(2)}`;
  let path = `M${points[0].x.toFixed(2)},${points[0].y.toFixed(2)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const midX = (points[index].x + points[index + 1].x) / 2;
    path += ` C${midX.toFixed(2)},${points[index].y.toFixed(2)} ${midX.toFixed(2)},${points[
      index + 1
    ].y.toFixed(2)} ${points[index + 1].x.toFixed(2)},${points[index + 1].y.toFixed(2)}`;
  }
  return path;
}

function WeekTrend({
  weeks,
  color,
  label,
}: {
  weeks: { start: string; end: string; value: number }[];
  color: string;
  label: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const max = Math.max(1, ...weeks.map((week) => week.value));
  const height = 80;
  const points = weeks.map((week, index) => ({
    ...week,
    index,
    x: ((index + 0.5) / Math.max(weeks.length, 1)) * 100,
    y: height - 2 - (week.value / max) * (height - 8),
  }));
  const line = smoothLine(points);
  const active = hovered !== null ? points[hovered] : null;

  return (
    <>
      <div className="flex items-center justify-between gap-2 text-xs leading-none text-ink-muted">
        <span className="truncate">
          {active ? `${active.start.slice(5)} ~ ${active.end.slice(5)}` : "近 12 周"}
        </span>
        <span className="truncate tabular-nums">
          {active ? `${active.value.toLocaleString("zh-CN")} 次` : label}
        </span>
      </div>
      <div className="relative min-h-0 flex-1" onMouseLeave={() => setHovered(null)}>
        <svg
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          className="h-full w-full"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.2} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          {line && (
            <path d={`${line} L100,${height} L0,${height} Z`} fill={`url(#${gradientId})`} />
          )}
          {line && (
            <path
              d={line}
              fill="none"
              stroke={color}
              strokeWidth={1.25}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        <div className="absolute inset-0 flex">
          {points.map((point) => (
            <button
              key={point.start}
              type="button"
              onMouseEnter={() => setHovered(point.index)}
              onFocus={() => setHovered(point.index)}
              onBlur={() => setHovered(null)}
              aria-label={`${point.start} ~ ${point.end}，${point.value.toLocaleString("zh-CN")} 次`}
              className="min-w-0 flex-1 rounded-sm outline-none focus-visible:bg-surface-subtle focus-visible:ring-1 focus-visible:ring-brand-primary/40"
            />
          ))}
        </div>
        {active && (
          <div
            className="pointer-events-none absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              left: `${active.x}%`,
              top: `${(active.y / height) * 100}%`,
              background: color,
            }}
          />
        )}
      </div>
    </>
  );
}

export function ActivityCalendar({ activity }: { activity: AdminActivity }) {
  const router = useRouter();
  const [metric, setMetric] = useState<AdminActivityMetricKey>(activity.metrics[0]?.key ?? "users");
  const [hovered, setHovered] = useState<{ date: string; value: number } | null>(null);
  const values = useMemo(
    () => activity.days.map((day) => day[metric] ?? 0).filter((value) => value > 0),
    [activity.days, metric]
  );
  const thresholds = useMemo(() => thresholdsFor(values), [values]);
  const weeks = useMemo(
    () => buildWeeks(activity.start, activity.end),
    [activity.start, activity.end]
  );
  const byDate = useMemo(
    () => new Map(activity.days.map((day) => [day.date, day[metric] ?? 0])),
    [activity.days, metric]
  );
  const cells = useMemo(
    () =>
      weeks.flatMap((week) =>
        week.days.map((day) => {
          const value = byDate.get(day.date) ?? 0;
          return {
            ...day,
            value,
            level: day.inRange ? levelOf(value, thresholds) : -1,
          };
        })
      ),
    [weeks, byDate, thresholds]
  );
  const metricMeta = activity.metrics.find((item) => item.key === metric) ?? activity.metrics[0];
  const total = metricMeta?.total ?? 0;
  const activeDays = values.length;
  const maxDay = values.reduce((max, value) => Math.max(max, value), 0);
  const avg = activeDays > 0 ? total / activeDays : 0;
  const peakDay = useMemo(() => {
    let best = { date: "", value: 0 };
    for (const day of activity.days) {
      const value = day[metric] ?? 0;
      if (value > best.value) best = { date: day.date, value };
    }
    return best;
  }, [activity.days, metric]);
  const recentWeeks = useMemo(
    () =>
      weeks.slice(-12).map((week) => {
        const inRange = week.days.filter((day) => day.inRange);
        return {
          start: inRange[0]?.date ?? week.days[0]?.date ?? "",
          end: inRange[inRange.length - 1]?.date ?? week.days[6]?.date ?? "",
          value: inRange.reduce((sum, day) => sum + (byDate.get(day.date) ?? 0), 0),
        };
      }),
    [weeks, byDate]
  );
  const gridWidth = weeks.length * (CELL + GAP) - GAP;
  const color = METRIC_COLOR[metric];
  const levelColors = [
    "rgb(0 0 0 / 0.05)",
    `color-mix(in srgb, ${color} 22%, white)`,
    `color-mix(in srgb, ${color} 42%, white)`,
    `color-mix(in srgb, ${color} 66%, white)`,
    color,
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 text-sm text-ink-muted">
          {hovered
            ? `${hovered.date} · ${metricMeta?.label ?? ""} ${hovered.value.toLocaleString("zh-CN")}`
            : METRIC_DESCRIPTION[metric]}
        </p>
        <div
          className="inline-flex items-center rounded-control bg-surface-muted p-[3px]"
          role="group"
          aria-label="切换日历指标"
        >
          {activity.metrics.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={metric === item.key}
              onClick={() => {
                setMetric(item.key);
                setHovered(null);
              }}
              className={cn(
                "h-8 rounded-control px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 max-sm:min-h-11",
                metric === item.key
                  ? "bg-surface text-ink shadow-hairline"
                  : "text-ink-muted hover:text-ink"
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 items-stretch gap-5">
        <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto pb-1">
          <div
            className="mt-5 grid shrink-0 grid-rows-7 gap-[3px] text-xs leading-none text-ink-muted"
            aria-hidden="true"
          >
            {WEEKDAYS.map((label, index) => (
              <span key={index} className="flex h-3 w-4 items-center justify-end pr-1">
                {label}
              </span>
            ))}
          </div>
          <div className="shrink-0">
            <div
              className="relative mb-1 h-4"
              style={{ width: `${gridWidth}px` }}
              aria-hidden="true"
            >
              {weeks.map((week, index) =>
                week.month ? (
                  <span
                    key={`${week.month}-${index}`}
                    className="absolute top-0 text-xs leading-none text-ink-muted"
                    style={{ left: `${index * (CELL + GAP)}px` }}
                  >
                    {week.month}
                  </span>
                ) : null
              )}
            </div>
            <div
              className="grid grid-flow-col grid-rows-7 gap-[3px]"
              onMouseLeave={() => setHovered(null)}
              role="img"
              aria-label={`近一年${metricMeta?.label ?? ""}日历，共 ${total.toLocaleString(
                "zh-CN"
              )}，活跃 ${activeDays} 天，单日最高 ${maxDay.toLocaleString("zh-CN")}`}
            >
              {cells.map((cell) =>
                cell.inRange ? (
                  <div
                    key={cell.date}
                    title={`${cell.date} · ${metricMeta?.label ?? ""} ${cell.value.toLocaleString(
                      "zh-CN"
                    )}`}
                    aria-label={`${cell.date}，${metricMeta?.label ?? ""} ${cell.value}`}
                    onMouseEnter={() => setHovered({ date: cell.date, value: cell.value })}
                    className={cn(
                      "rounded-[2px] transition-shadow",
                      hovered?.date === cell.date && "ring-1 ring-brand-primary/60"
                    )}
                    style={{
                      width: CELL,
                      height: CELL,
                      backgroundColor: levelColors[cell.level] ?? levelColors[0],
                    }}
                  />
                ) : (
                  <div key={cell.date} aria-hidden="true" style={{ width: CELL, height: CELL }} />
                )
              )}
            </div>
          </div>
        </div>

        <div className="hidden w-56 shrink-0 flex-col justify-between gap-3 border-l border-line pl-5 xl:flex">
          <div>
            <p className="text-xs leading-none text-ink-muted">近一年</p>
            <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2">
              <div>
                <p className="text-xs leading-none text-ink-muted">累计</p>
                <p className="mt-1 text-base font-semibold tabular-nums leading-tight">
                  {total.toLocaleString("zh-CN")}
                </p>
              </div>
              <div>
                <p className="text-xs leading-none text-ink-muted">活跃天数</p>
                <p className="mt-1 text-base font-semibold tabular-nums leading-tight">
                  {activeDays}
                </p>
              </div>
              <div>
                <p className="text-xs leading-none text-ink-muted">活跃日平均</p>
                <p className="mt-1 text-base font-semibold tabular-nums leading-tight">
                  {activeDays > 0
                    ? (avg >= 10 ? Math.round(avg) : Math.round(avg * 10) / 10).toLocaleString(
                        "zh-CN"
                      )
                    : "0"}
                </p>
              </div>
              <div>
                <p className="text-xs leading-none text-ink-muted">单日峰值</p>
                <p className="mt-1 text-base font-semibold tabular-nums leading-tight">
                  {maxDay.toLocaleString("zh-CN")}
                  {peakDay.date && (
                    <span className="ml-1 text-xs font-normal text-ink-muted">
                      {peakDay.date.slice(5)}
                    </span>
                  )}
                </p>
              </div>
            </div>
          </div>
          <div className="flex h-20 flex-col">
            <WeekTrend
              weeks={recentWeeks}
              color={color}
              label={`活跃 ${recentWeeks.filter((week) => week.value > 0).length} 周`}
            />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 text-xs text-ink-muted">
          <span>少</span>
          {levelColors.map((levelColor) => (
            <span
              key={levelColor}
              className="h-2.5 w-2.5 rounded-[2px]"
              style={{ backgroundColor: levelColor }}
              aria-hidden="true"
            />
          ))}
          <span>多</span>
        </div>
        <button
          type="button"
          onClick={() => router.refresh()}
          className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-xs text-ink-muted hover:bg-surface-subtle hover:text-ink"
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
          刷新
        </button>
      </div>

      <table className="sr-only">
        <caption>近一年有活动的日期明细</caption>
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">{metricMeta?.label ?? "数量"}</th>
          </tr>
        </thead>
        <tbody>
          {activity.days
            .filter((day) => (day[metric] ?? 0) > 0)
            .map((day) => (
              <tr key={day.date}>
                <th scope="row">{day.date}</th>
                <td>{day[metric] ?? 0}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
