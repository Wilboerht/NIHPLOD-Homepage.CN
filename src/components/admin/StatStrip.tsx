import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface StatStripItem {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  muted?: boolean;
  tone?: "default" | "danger" | "warning" | "primary";
  /** 可选下钻链接：整项可点击 */
  href?: string;
  /** 子站链接建议新标签打开，避免丢失主站上下文 */
  newTab?: boolean;
}

interface StatStripProps {
  items: StatStripItem[];
  className?: string;
  /** strip：桌面端单行等分（默认）；grid：固定两列；responsive：窄屏两列、中屏三列、xl 单行 */
  layout?: "strip" | "grid" | "responsive";
}

/**
 * 紧凑指标条：无独立描边卡片，桌面端用细分隔线等分，移动端两列堆叠。
 * 用于仪表盘概览、可收起面板内部等需要降低视觉噪声的区域。
 */
export function StatStrip({ items, className, layout = "strip" }: StatStripProps) {
  if (items.length === 0) return null;

  return (
    <dl
      className={cn(
        "grid gap-x-4 gap-y-4",
        layout === "strip"
          ? "grid-cols-2 sm:auto-cols-fr sm:grid-flow-col sm:gap-x-0 sm:gap-y-0 sm:divide-x sm:divide-line"
          : layout === "responsive"
            ? "grid-cols-2 md:grid-cols-3 xl:auto-cols-fr xl:grid-flow-col xl:gap-x-0 xl:gap-y-0 xl:divide-x xl:divide-line"
            : "grid-cols-2",
        items.length === 1 && "grid-cols-1",
        className
      )}
    >
      {items.map((item) => (
        <div
          key={item.label}
          className={cn(
            "min-w-0",
            layout === "strip" && "sm:px-4 sm:first:pl-0 sm:last:pr-0",
            layout === "responsive" && "xl:px-4 xl:first:pl-0 xl:last:pr-0",
            item.href && "group relative rounded-control transition-colors hover:bg-surface-subtle"
          )}
        >
          {item.href && (
            <Link
              href={item.href}
              target={item.newTab ? "_blank" : undefined}
              rel={item.newTab ? "noopener noreferrer" : undefined}
              aria-label={`${item.label}：查看详情`}
              className="absolute inset-0 z-10 rounded-control focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
            />
          )}
          <dt className="flex items-center gap-1.5 text-xs text-ink-muted">
            {item.icon && <span className="shrink-0">{item.icon}</span>}
            <span className="truncate">{item.label}</span>
          </dt>
          <dd
            className={cn(
              "mt-1 text-xl font-semibold tabular-nums tracking-tight transition-colors",
              item.muted
                ? "text-ink-muted"
                : item.tone === "danger"
                  ? "text-status-danger-fg"
                  : item.tone === "warning"
                    ? "text-status-warning-strong"
                    : item.tone === "primary"
                      ? "text-brand-primary"
                      : "text-ink",
              item.href && "group-hover:opacity-80"
            )}
          >
            {item.value}
          </dd>
          {item.description && (
            <dd className="mt-0.5 truncate text-xs text-ink-muted">{item.description}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
