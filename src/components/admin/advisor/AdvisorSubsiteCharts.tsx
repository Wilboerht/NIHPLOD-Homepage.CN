"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  AdvisorSkinTypeDistributionItem,
  AdvisorWeeklyGrowthItem,
} from "@/types/advisor-dashboard";

const SKIN_TYPE_LABELS: Record<string, string> = {
  dry: "干性",
  oily: "油性",
  combination: "混合性",
  combination_dry: "混合偏干",
  combination_oily: "混合偏油",
  sensitive: "敏感肌",
  normal: "中性",
};

/** 肤质配色统一走管理端图表 token，避免依赖子站返回的十六进制色 */
const SKIN_TYPE_COLORS: Record<string, string> = {
  dry: "var(--chart-4)",
  oily: "var(--chart-2)",
  combination: "var(--chart-5)",
  combination_dry: "var(--chart-1)",
  combination_oily: "var(--chart-6)",
  sensitive: "var(--chart-3)",
  normal: "var(--status-success-fg)",
};

const WEEKDAY_LABELS: Record<string, string> = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日",
};

export function advisorSkinTypeLabel(key: string, fallback?: string): string {
  return SKIN_TYPE_LABELS[key] ?? fallback ?? key;
}

export const WEEKLY_STARTED_COLOR = "var(--chart-4)";
export const WEEKLY_COMPLETED_COLOR = "var(--chart-1)";

interface TooltipEntry {
  name?: string;
  value?: number | string;
  color?: string;
  payload?: { label?: string };
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-surface border border-line bg-surface px-2.5 py-1.5 text-xs shadow-popover">
      <p className="text-ink-muted">{payload[0]?.payload?.label ?? label}</p>
      <div className="mt-1 space-y-0.5">
        {payload.map((entry, index) => (
          <p
            key={`${entry.name ?? "value"}-${index}`}
            className="flex items-center gap-1.5 tabular-nums text-ink"
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: entry.color }}
              aria-hidden="true"
            />
            <span className="text-ink-muted">{entry.name}</span>
            <span className="ml-auto pl-2 font-medium">
              {Number(entry.value ?? 0).toLocaleString("zh-CN")}
            </span>
          </p>
        ))}
      </div>
    </div>
  );
}

/** 肤质分布：环形图 + 明细图例，替代原来的单条堆叠进度条 */
export function SkinTypeDonutChart({
  items,
  total,
}: {
  items: AdvisorSkinTypeDistributionItem[];
  total: number;
}) {
  const rows = items
    .filter((item) => item.value > 0)
    .map((item) => ({
      key: item.key,
      label: advisorSkinTypeLabel(item.key, item.name),
      value: item.value,
      color: SKIN_TYPE_COLORS[item.key] ?? item.fill,
    }))
    .sort((a, b) => b.value - a.value);

  if (rows.length === 0 || total <= 0) {
    return <p className="text-xs text-ink-muted">暂无肤质数据</p>;
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
      <div
        className="relative mx-auto h-28 w-28 shrink-0"
        role="img"
        aria-label={`肤质分布，共 ${total.toLocaleString("zh-CN")} 条`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={rows}
              dataKey="value"
              nameKey="label"
              innerRadius="64%"
              outerRadius="96%"
              paddingAngle={2}
              stroke="none"
              isAnimationActive={false}
            >
              {rows.map((row) => (
                <Cell key={row.key} fill={row.color} />
              ))}
            </Pie>
            <Tooltip content={<ChartTooltip />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-lg font-semibold tabular-nums leading-none text-ink">
            {total.toLocaleString("zh-CN")}
          </span>
          <span className="mt-1 text-xs text-ink-muted">总样本</span>
        </div>
      </div>

      <ul className="grid min-w-0 flex-1 grid-cols-1 gap-y-2">
        {rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-2 text-xs">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: row.color }}
                aria-hidden="true"
              />
              <span className="truncate text-ink-secondary">{row.label}</span>
            </span>
            <span className="shrink-0 font-mono tabular-nums text-ink-muted">
              {row.value.toLocaleString("zh-CN")} · {Math.round((row.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>

      <table className="sr-only">
        <caption>肤质分布明细</caption>
        <thead>
          <tr>
            <th scope="col">类型</th>
            <th scope="col">数量</th>
            <th scope="col">占比</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.label}</th>
              <td>{row.value}</td>
              <td>{Math.round((row.value / total) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 近 7 日开始 / 完成：分组柱状图，替代双进度条 */
export function WeeklyGrowthChart({ items }: { items: AdvisorWeeklyGrowthItem[] }) {
  if (items.length === 0) {
    return <p className="text-xs text-ink-muted">暂无趋势数据</p>;
  }

  const data = items.map((item) => ({
    ...item,
    label: WEEKDAY_LABELS[item.day] ?? item.day,
  }));

  return (
    <div>
      <div className="h-24 w-full" role="img" aria-label="近 7 日开始与完成趋势">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 0, left: 4 }}
            barCategoryGap={20}
          >
            <CartesianGrid vertical={false} stroke="rgb(var(--line-rgb) / 0.08)" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "rgb(var(--ink-muted-rgb) / 0.65)" }}
            />
            <YAxis hide allowDecimals={false} />
            <Tooltip
              cursor={{ fill: "rgb(var(--surface-muted-rgb) / 0.04)" }}
              content={<ChartTooltip />}
            />
            <Bar
              dataKey="started"
              name="开始"
              fill={WEEKLY_STARTED_COLOR}
              radius={[3, 3, 0, 0]}
              barSize={10}
              isAnimationActive={false}
            />
            <Bar
              dataKey="completed"
              name="完成"
              fill={WEEKLY_COMPLETED_COLOR}
              radius={[3, 3, 0, 0]}
              barSize={10}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <table className="sr-only">
        <caption>近 7 日开始与完成趋势</caption>
        <thead>
          <tr>
            <th scope="col">星期</th>
            <th scope="col">开始</th>
            <th scope="col">完成</th>
          </tr>
        </thead>
        <tbody>
          {data.map((item) => (
            <tr key={item.day}>
              <th scope="row">{item.label}</th>
              <td>{item.started}</td>
              <td>{item.completed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
