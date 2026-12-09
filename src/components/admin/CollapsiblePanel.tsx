import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

interface CollapsiblePanelProps {
  title: ReactNode;
  /** 收起状态下的一行摘要，展开后自动隐藏 */
  summary?: ReactNode;
  defaultOpen?: boolean;
  /** 受控展开状态；不传时为非受控 */
  open?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}

/**
 * 可收起面板：基于原生 details/summary，无额外 JS、键盘可操作。
 * 默认收起，适合承载次要统计或低频信息。
 */
export function CollapsiblePanel({
  title,
  summary,
  defaultOpen = false,
  open,
  onToggle,
  className,
  children,
}: CollapsiblePanelProps) {
  return (
    <details
      open={open ?? (defaultOpen || undefined)}
      onToggle={(event) => onToggle?.(event.currentTarget.open)}
      className={cn("group rounded-card bg-surface ring-1 ring-line", className)}
    >
      <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 sm:px-5 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-medium text-ink">{title}</h2>
          {summary && (
            <p className="mt-0.5 truncate text-xs text-ink-muted group-open:hidden">{summary}</p>
          )}
        </div>
        <ChevronDown
          aria-hidden="true"
          className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-line px-4 pb-4 pt-3 sm:px-5 sm:pb-5 sm:pt-4">{children}</div>
    </details>
  );
}
