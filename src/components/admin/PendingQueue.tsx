import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { CheckCircle2, ChevronRight, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { PanelCard } from "./PanelCard";

export interface PendingQueueItem {
  key: string;
  label: string;
  count: number;
  href: string;
  icon: LucideIcon;
  /** 最早一条未处理记录时间，用于显示积压时长 */
  oldestAt?: string;
  /** 消费补录等队列的申报金额（元） */
  amountYuan?: number;
}

interface QueueAge {
  label: string;
  minutes: number;
}

/** 将时间格式化为“最老 X 分钟/小时/天”，不展示具体日期 */
function formatAge(value: string): QueueAge | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const diffMinutes = Math.floor(Math.max(0, Date.now() - date.getTime()) / (1000 * 60));
  if (diffMinutes < 60) return { label: `${Math.max(1, diffMinutes)} 分钟`, minutes: diffMinutes };
  if (diffMinutes < 60 * 24) {
    return { label: `${Math.floor(diffMinutes / 60)} 小时`, minutes: diffMinutes };
  }
  return { label: `${Math.floor(diffMinutes / (60 * 24))} 天`, minutes: diffMinutes };
}

const ONE_DAY = 60 * 24;
const THREE_DAYS = ONE_DAY * 3;

interface PendingQueueProps {
  items: PendingQueueItem[];
  className?: string;
}

/**
 * 仪表盘业务待办：只渲染有积压的队列，全部清零时展示成功态。
 * 积压超过 24 小时转为琥珀色，超过 72 小时转为红色，便于快速识别优先级。
 */
export function PendingQueue({ items, className }: PendingQueueProps) {
  const visibleItems = items.filter((item) => item.count > 0);
  const total = visibleItems.reduce((sum, item) => sum + item.count, 0);
  const columnsCls =
    visibleItems.length === 1
      ? "grid-cols-1"
      : visibleItems.length === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : visibleItems.length === 3
          ? "grid-cols-1 sm:grid-cols-3"
          : visibleItems.length === 4
            ? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4"
            : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-5";

  if (visibleItems.length === 0) {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-4 py-3 text-sm text-status-success-fg",
          className
        )}
      >
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>所有队列已清零，暂无待处理事项</span>
        <span className="ml-auto text-xs text-ink-muted">共 0 项</span>
      </div>
    );
  }

  return (
    <PanelCard
      title={
        <span className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-ink-muted" />
          待处理
        </span>
      }
      action={<span className="text-xs text-ink-muted">共 {total} 项</span>}
      padding="none"
      headerClassName="mb-0 border-b border-line px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
      className={className}
    >
      <div className={cn("grid gap-px bg-line", columnsCls)}>
        {visibleItems.map((item, index) => {
          const Icon = item.icon;
          const age = item.oldestAt ? formatAge(item.oldestAt) : null;
          const warning = Boolean(age && age.minutes >= ONE_DAY);
          const critical = Boolean(age && age.minutes >= THREE_DAYS);
          const spanLast = visibleItems.length === 5 && index === visibleItems.length - 1;

          return (
            <Link
              key={item.key}
              href={item.href}
              aria-label={`${item.label} ${item.count} 项`}
              className={cn(
                "group flex min-h-[80px] min-w-0 items-center gap-3 bg-surface p-4 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40",
                spanLast && "sm:col-span-2 xl:col-span-1"
              )}
            >
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-md",
                  critical
                    ? "bg-status-danger-soft text-status-danger-fg"
                    : warning
                      ? "bg-status-warning-soft text-status-warning-fg"
                      : "bg-surface-muted text-ink-muted"
                )}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-ink-muted">{item.label}</span>
                <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-2xl font-semibold tabular-nums tracking-tight text-ink">
                    {item.count}
                  </span>
                  {item.amountYuan !== undefined && item.amountYuan > 0 && (
                    <span className="text-xs text-ink-muted">
                      申报 ¥{item.amountYuan.toLocaleString("zh-CN")}
                    </span>
                  )}
                  {age && (
                    <span
                      className={cn(
                        "text-xs",
                        critical
                          ? "text-status-danger-fg"
                          : warning
                            ? "text-status-warning-strong"
                            : "text-ink-muted"
                      )}
                    >
                      最老 {age.label}
                    </span>
                  )}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
            </Link>
          );
        })}
      </div>
    </PanelCard>
  );
}
