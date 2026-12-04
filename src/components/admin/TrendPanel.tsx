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

function shortDay(day: string): string {
  const [, month, date] = day.split("-");
  return month && date ? `${month}-${date}` : day;
}

/**
 * 仪表盘近 7 日趋势：纯 CSS 柱状图，不引入图表库。
 * 每个系列提供可读的 aria-label，屏幕阅读器可获取每日数值。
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
          const max = Math.max(1, ...item.values);
          return (
            <section
              key={item.key}
              className={cn("min-w-0", seriesIndex > 0 && dividerCls)}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className="text-sm font-medium text-ink">{item.label}</h3>
                <p className="text-xs tabular-nums text-ink-muted">
                  今日 <span className="font-medium text-ink">{today}</span> · 7 日{" "}
                  {total.toLocaleString("zh-CN")}
                  {item.description ? ` · ${item.description}` : ""}
                </p>
              </div>
              <div
                role="img"
                aria-label={`${item.label}：${item.values
                  .map((value, index) => `${shortDay(days[index] ?? "")} ${value}`)
                  .join("，")}`}
                className="mt-3 flex h-24 items-end gap-1.5 border-b border-line"
              >
                {item.values.map((value, index) => (
                  <div
                    key={`${item.key}-${days[index] ?? index}`}
                    className="group flex h-full flex-1 items-end"
                    title={`${shortDay(days[index] ?? "")}：${value}`}
                  >
                    <div
                      className={cn(
                        "w-full rounded-t-[3px] transition-colors",
                        value === 0
                          ? "bg-surface-muted"
                          : index === item.values.length - 1
                            ? "bg-brand-primary"
                            : "bg-brand-primary/55 group-hover:bg-brand-primary"
                      )}
                      style={{
                        height: `${value === 0 ? 2 : Math.max(8, (value / max) * 100)}%`,
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="mt-2 flex justify-between text-xs tabular-nums text-ink-muted">
                <span>{shortDay(days[0] ?? "")}</span>
                <span>今日</span>
              </div>
            </section>
          );
        })}
      </div>
    </PanelCard>
  );
}
