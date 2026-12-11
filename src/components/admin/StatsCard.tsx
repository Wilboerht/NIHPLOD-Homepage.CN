"use client";

import Link from "next/link";
import { ReactNode } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";

interface StatsCardProps {
  title: string;
  value: number | string;
  icon: ReactNode;
  description?: ReactNode;
  /** 描述色调：有新增时用 positive，其余保持 muted */
  descriptionTone?: "muted" | "positive";
  /** 数值色调：需要关注的风险指标用 warning */
  valueTone?: "default" | "warning";
  trend?: {
    value: number;
    isPositive: boolean;
    /** 对比周期文案，默认「较上月」 */
    label?: string;
  };
  href?: string;
  className?: string;
  loading?: boolean;
}

/**
 * 统计卡片组件
 * 视觉对齐 shadcn KPI 卡：标签在上、数值最大、图标弱化到右上角。
 * 传入 href 时整张卡片可点击，用于仪表盘指标下钻。
 */
export function StatsCard({
  title,
  value,
  icon,
  description,
  descriptionTone = "muted",
  valueTone = "default",
  trend,
  href,
  className,
  loading = false,
}: StatsCardProps) {
  const card = (
    <div
      className={cn(
        "rounded-card bg-surface p-3 ring-1 ring-line transition-colors",
        href && "group h-full hover:bg-surface-subtle",
        className
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-ink-muted">{title}</p>
          {loading ? (
            <Skeleton className="mt-2 h-8 w-20" />
          ) : (
            <p
              className={cn(
                "mt-1 text-3xl font-semibold tabular-nums tracking-tight",
                valueTone === "warning" ? "text-status-warning-strong" : "text-ink"
              )}
            >
              {value}
            </p>
          )}
          {description && (
            <div
              className={cn(
                "mt-1 text-xs",
                descriptionTone === "positive" ? "text-status-success-fg" : "text-ink-muted"
              )}
            >
              {description}
            </div>
          )}
          {trend && !loading && (
            <p
              className={cn(
                "mt-2 text-xs font-medium",
                trend.isPositive ? "text-status-success-fg" : "text-status-danger-fg"
              )}
            >
              {trend.isPositive ? "↑" : "↓"} {Math.abs(trend.value)}%
              <span className="ml-1 text-ink-muted">{trend.label ?? "较上月"}</span>
            </p>
          )}
        </div>
        <span className="shrink-0 text-ink-muted [&_svg]:h-4 [&_svg]:w-4" aria-hidden="true">
          {icon}
        </span>
      </div>
    </div>
  );

  if (!href) return card;

  return (
    <Link
      href={href}
      className="block h-full rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
    >
      {card}
    </Link>
  );
}
