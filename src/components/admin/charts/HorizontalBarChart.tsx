"use client";

import { useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AdminDistributionItem, AdminDistributionTone } from "@/lib/admin-stats-data";

const TONE_COLORS: Record<AdminDistributionTone, string> = {
  slate: "var(--chart-6)",
  sky: "var(--chart-4)",
  amber: "var(--chart-2)",
  violet: "var(--chart-5)",
  teal: "var(--chart-1)",
  emerald: "var(--chart-1)",
  rose: "var(--chart-3)",
};

interface ChartRow extends AdminDistributionItem {
  percent: number;
  display: string;
  placeholder?: boolean;
}

interface HorizontalBarChartProps {
  items: AdminDistributionItem[];
  total: number;
  ariaLabel: string;
  minCategories?: number;
}

function BarTooltipContent({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ChartRow }>;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row || row.placeholder) return null;
  return (
    <div className="rounded-surface border border-line bg-surface px-2.5 py-1.5 text-xs shadow-popover">
      <p className="font-medium text-ink">{row.label}</p>
      <p className="mt-0.5 tabular-nums text-ink-muted">
        {row.count.toLocaleString("zh-CN")} · {row.percent.toFixed(1)}%
      </p>
    </div>
  );
}

/**
 * Co-data 风格水平柱状图：可点击下钻 + 读屏表格 + 文本链接兜底。
 */
export function HorizontalBarChart({
  items,
  total,
  ariaLabel,
  minCategories = 5,
}: HorizontalBarChartProps) {
  const router = useRouter();
  const rows = useMemo<ChartRow[]>(() => {
    const base = items.map((item) => {
      const percent = total > 0 ? (item.count / total) * 100 : 0;
      return {
        ...item,
        percent,
        display: `${item.count.toLocaleString("zh-CN")} · ${percent.toFixed(1)}%`,
      };
    });
    const padded: ChartRow[] = [...base];
    for (let index = base.length; index < Math.max(minCategories, base.length); index += 1) {
      padded.push({
        key: `placeholder-${index}`,
        label: "",
        count: 0,
        percent: 0,
        display: "",
        tone: "slate",
        placeholder: true,
      });
    }
    return padded;
  }, [items, total, minCategories]);
  const hasLinks = items.some((item) => item.href);
  const maxPercent = Math.max(
    0,
    ...items.map((item) => (total > 0 ? (item.count / total) * 100 : 0))
  );
  const scaleMax = Math.max(10, Math.ceil(maxPercent / 10) * 10);
  /** 固定高度对齐 Co-data 仪表盘分布图，分类更多时压缩行高而不是拉长卡片 */
  const height = 220;
  const barSize = Math.min(22, Math.floor(height / Math.max(rows.length, 1)) - 6);

  return (
    <>
      <div style={{ height }} aria-label={ariaLabel} role="img">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 0, right: 92, bottom: 0, left: 0 }}
            barCategoryGap={14}
          >
            <CartesianGrid horizontal={false} stroke="rgb(var(--line-rgb) / 0.1)" />
            <XAxis
              type="number"
              domain={[0, scaleMax]}
              tickFormatter={(value: number) => `${value}%`}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: "rgb(var(--ink-muted-rgb) / 0.65)" }}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={76}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 12, fill: "rgb(var(--ink-secondary-rgb))" }}
            />
            <Tooltip cursor={false} content={<BarTooltipContent />} />
            <Bar
              dataKey="percent"
              fill="var(--chart-1)"
              isAnimationActive={false}
              barSize={barSize}
              radius={[0, 4, 4, 0]}
              className={hasLinks ? "cursor-pointer" : undefined}
              onClick={(entry) => {
                const row = (entry as { payload?: ChartRow }).payload;
                if (row?.href) router.push(row.href);
              }}
            >
              {rows.map((row) => (
                <Cell
                  key={row.key}
                  fill={row.placeholder ? "transparent" : TONE_COLORS[row.tone ?? "slate"]}
                />
              ))}
              <LabelList
                dataKey="display"
                position="right"
                fill="rgb(var(--ink-muted-rgb) / 0.65)"
                fontSize={11}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {hasLinks && (
        <nav
          aria-label={`${ariaLabel}筛选`}
          className="sr-only focus-within:not-sr-only focus-within:mt-2 focus-within:flex focus-within:flex-wrap focus-within:gap-2"
        >
          {items
            .filter((item) => item.href)
            .map((item) => (
              <Link
                key={item.key}
                href={item.href!}
                className="rounded-control px-2 py-1 text-sm underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-brand-primary/40"
              >
                查看{item.label}
              </Link>
            ))}
        </nav>
      )}

      <table className="sr-only">
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <th scope="col">类别</th>
            <th scope="col">数量</th>
            <th scope="col">占比</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const percent = total > 0 ? (item.count / total) * 100 : 0;
            return (
              <tr key={item.key}>
                <th scope="row">{item.label}</th>
                <td>{item.count.toLocaleString("zh-CN")}</td>
                <td>{percent.toFixed(1)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
