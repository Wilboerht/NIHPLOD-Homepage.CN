import Link from "next/link";
import { ArrowUpRight, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface ActionSummaryCardProps {
  count: number;
  href: string;
  hint?: string;
  className?: string;
}

/**
 * dashboard KPI 网格中的“待处理”行动卡：与 Co-data ActionSummary 对齐。
 * 数量为 0 时不再渲染误导性的链接，改为完成态。
 */
export function ActionSummaryCard({ count, href, hint, className }: ActionSummaryCardProps) {
  const content = (
    <div className="flex h-full flex-col rounded-card bg-brand-primary/5 p-3 ring-1 ring-brand-primary/20 transition-colors group-hover:bg-brand-primary/10">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-ink-muted">待处理</p>
          <p className="mt-1 text-3xl font-semibold tabular-nums tracking-tight text-ink">
            {count.toLocaleString("zh-CN")}
          </p>
          <p className="mt-1 text-xs text-ink-muted">
            {count > 0 ? (
              <span className="font-medium text-brand-primary">去处理</span>
            ) : (
              <span className="text-status-success-fg">全部处理完成</span>
            )}
            {hint ? <span className="ml-1">· {hint}</span> : null}
          </p>
        </div>
        {count > 0 ? (
          <ArrowUpRight className="h-4 w-4 shrink-0 text-brand-primary" aria-hidden="true" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-status-success-fg" aria-hidden="true" />
        )}
      </div>
    </div>
  );

  if (count <= 0) {
    return <div className={cn("rounded-card", className)}>{content}</div>;
  }

  return (
    <Link
      href={href}
      aria-label={`待处理 ${count} 项，进入处理`}
      className={cn(
        "group rounded-card outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2",
        className
      )}
    >
      {content}
    </Link>
  );
}
