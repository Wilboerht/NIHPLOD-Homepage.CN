"use client";

import { useId } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PanelCard } from "./PanelCard";
import { Empty } from "@/components/ui/Empty";
import { cn } from "@/lib/utils";

export interface TrendSeries {
  key: string;
  label: string;
  values: number[];
  description?: string;
}

interface TrendPanelProps {
  days: string[];
  series: TrendSeries[];
}

const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];

function shortDay(day: string): string {
  const [, month, date] = day.split("-");
  return month && date ? `${month}-${date}` : day;
}

function TrendTooltipContent({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ payload?: { day?: string; value?: number } }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  return (
    <div className="rounded-surface border border-line bg-surface px-2.5 py-1.5 text-xs shadow-popover">
      <p className="text-ink-muted">{row?.day ?? label}</p>
      <p className="mt-0.5 font-medium tabular-nums text-ink">
        {Number(row?.value ?? 0).toLocaleString("zh-CN")}
      </p>
    </div>
  );
}

function SeriesChart({
  days,
  values,
  label,
  color,
}: {
  days: string[];
  values: number[];
  label: string;
  color: string;
}) {
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const data = days.map((day, index) => ({ day: shortDay(day), value: values[index] ?? 0 }));

  return (
    <div className="h-24 w-full" role="img" aria-label={`${label}近 7 日走势`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <XAxis dataKey="day" hide />
          <YAxis hide domain={[0, "auto"]} />
          <Tooltip
            cursor={{ stroke: "rgb(var(--line-rgb) / 0.2)" }}
            content={<TrendTooltipContent />}
          />
          <Area
            type="monotone"
            dataKey="value"
            stroke={color}
            strokeWidth={1.5}
            fill={`url(#${gradientId})`}
            isAnimationActive={false}
            dot={false}
            activeDot={{ r: 3, strokeWidth: 0, fill: color }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * 仪表盘近 7 日趋势：Recharts 面积图 + Tooltip + 读屏明细；
 * 多序列在桌面端等分平铺。
 */
export function TrendPanel({ days, series }: TrendPanelProps) {
  if (series.length === 0 || days.length === 0) return null;

  const description = `近 7 日${series.map((item) => item.label).join("、")}走势，按自然日统计。`;
  const lastDay = shortDay(days[days.length - 1] ?? "");
  const hasData = series.some((item) => item.values.some((value) => value > 0));
  const layoutCls =
    series.length === 1
      ? "grid-cols-1"
      : series.length === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : series.length === 3
          ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
          : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4";
  const dividerCls =
    series.length === 3
      ? "lg:border-l lg:border-line lg:pl-5"
      : "xl:border-l xl:border-line xl:pl-5";

  if (!hasData) {
    return (
      <PanelCard title="近 7 日趋势" description={description}>
        <Empty
          variant="plain"
          className="py-8"
          title="近 7 日暂无新增数据"
          description="有新用户、留言、消费申报或兑换后会显示在这里"
        />
      </PanelCard>
    );
  }

  return (
    <PanelCard
      title="近 7 日趋势"
      description={description}
      action={<span className="text-xs tabular-nums text-ink-muted">截至 {lastDay}</span>}
    >
      <div className={cn("grid gap-5", layoutCls)}>
        {series.map((item, seriesIndex) => {
          const total = item.values.reduce((sum, value) => sum + value, 0);
          const today = item.values[item.values.length - 1] ?? 0;
          return (
            <section key={item.key} className={cn("min-w-0", seriesIndex > 0 && dividerCls)}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className="text-sm font-medium text-ink">{item.label}</h3>
                <p className="text-xs tabular-nums text-ink-muted">
                  今日 <span className="font-medium text-ink">{today}</span> · 7 日{" "}
                  {total.toLocaleString("zh-CN")}
                  {item.description ? ` · ${item.description}` : ""}
                </p>
              </div>
              <div className="mt-3">
                <SeriesChart
                  days={days}
                  values={item.values}
                  label={item.label}
                  color={SERIES_COLORS[seriesIndex % SERIES_COLORS.length]}
                />
              </div>
              <div className="mt-2 flex justify-between text-xs tabular-nums text-ink-muted">
                <span>{shortDay(days[0] ?? "")}</span>
                <span>今日</span>
              </div>
            </section>
          );
        })}
      </div>

      <table className="sr-only">
        <caption>{description}</caption>
        <thead>
          <tr>
            <th scope="col">日期</th>
            {series.map((item) => (
              <th key={item.key} scope="col">
                {item.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((day, index) => (
            <tr key={day}>
              <th scope="row">{day}</th>
              {series.map((item) => (
                <td key={item.key}>{item.values[index] ?? 0}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </PanelCard>
  );
}
