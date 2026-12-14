"use client";

import { useId } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface EventTrendPoint {
  /** UTC+8 日期键：YYYY-MM-DD */
  day: string;
  success: number;
  failed: number;
}

interface ChartRow extends EventTrendPoint {
  label: string;
}

const SUCCESS_COLOR = "var(--chart-1)";
const FAILED_COLOR = "var(--chart-3)";
const AXIS_TICK_FILL = "rgb(var(--ink-muted-rgb) / 0.75)";
const GRID_STROKE = "rgb(var(--line-rgb) / 0.12)";

function shortDay(day: string): string {
  const [, month, date] = day.split("-");
  return month && date ? `${month}-${date}` : day;
}

function formatAxisValue(value: number): string {
  if (value >= 10000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function EventTrendTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ChartRow }>;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const total = row.success + row.failed;
  const failRate = total > 0 ? ((row.failed / total) * 100).toFixed(1) : "0.0";

  return (
    <div className="rounded-surface border border-line bg-surface px-2.5 py-2 text-xs shadow-popover">
      <p className="font-medium text-ink">{row.day}</p>
      <div className="mt-1 space-y-0.5 tabular-nums">
        <p className="flex items-center gap-1.5 text-ink-secondary">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full"
            style={{ background: SUCCESS_COLOR }}
          />
          成功 {row.success.toLocaleString("zh-CN")}
        </p>
        <p className="flex items-center gap-1.5 text-ink-secondary">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full"
            style={{ background: FAILED_COLOR }}
          />
          失败 {row.failed.toLocaleString("zh-CN")}
        </p>
        <p className="text-ink-muted">失败占比 {failRate}%</p>
      </div>
    </div>
  );
}

/**
 * SSO 近 7 日事件趋势：成功面积 + 失败折线共享同一 Y 轴。
 * 失败不再使用独立缩放，避免小幅失败被放大；X 轴逐日标注便于定位峰值日期。
 */
export function EventTrendChart({
  data,
  className = "h-48",
}: {
  data: EventTrendPoint[];
  className?: string;
}) {
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const rows: ChartRow[] = data.map((point) => ({ ...point, label: shortDay(point.day) }));
  const hasData = rows.some((row) => row.success + row.failed > 0);

  if (!hasData) {
    return (
      <div className={className}>
        <div className="flex h-full items-center justify-center text-sm text-ink-muted">
          近 7 日暂无事件
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={className} role="img" aria-label="近 7 日 SSO 事件成功与失败趋势">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={SUCCESS_COLOR} stopOpacity={0.2} />
                <stop offset="100%" stopColor={SUCCESS_COLOR} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke={GRID_STROKE} />
            <XAxis
              dataKey="label"
              interval={0}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: AXIS_TICK_FILL }}
              dy={4}
            />
            <YAxis
              width={38}
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: AXIS_TICK_FILL }}
              tickFormatter={formatAxisValue}
            />
            <Tooltip
              cursor={{ stroke: "rgb(var(--line-rgb) / 0.35)" }}
              content={<EventTrendTooltip />}
            />
            <Area
              type="monotone"
              dataKey="success"
              name="成功"
              stroke={SUCCESS_COLOR}
              strokeWidth={2}
              fill={`url(#${gradientId})`}
              dot={false}
              activeDot={{ r: 3.5, strokeWidth: 0, fill: SUCCESS_COLOR }}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="failed"
              name="失败"
              stroke={FAILED_COLOR}
              strokeWidth={2}
              dot={{ r: 2.5, strokeWidth: 0, fill: FAILED_COLOR }}
              activeDot={{ r: 4, strokeWidth: 0, fill: FAILED_COLOR }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <table className="sr-only">
        <caption>近 7 日 SSO 事件成功与失败趋势</caption>
        <thead>
          <tr>
            <th scope="col">日期</th>
            <th scope="col">成功</th>
            <th scope="col">失败</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.day}>
              <th scope="row">{row.day}</th>
              <td>{row.success}</td>
              <td>{row.failed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
