"use client";

import { useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { PanelCard } from "./PanelCard";

interface ListToolbarProps {
  children: ReactNode;
  /** 高级筛选内容；提供后自动显示展开按钮 */
  advanced?: ReactNode;
  /** 高级筛选已生效数量 */
  advancedCount?: number;
  /** 当前所有筛选数量；>0 时显示清除 */
  activeCount?: number;
  onClear?: () => void;
  /** 右侧操作（导出/刷新等） */
  actions?: ReactNode;
  /** 筛选下方的 chips */
  chips?: ReactNode;
  className?: string;
}

/**
 * 列表筛选工具栏：搜索 + 主筛选 + 高级筛选 + 清除 + 操作区 + chips。
 * 统一页面视觉与交互节奏，避免每页手写工具条。
 */
export function ListToolbar({
  children,
  advanced,
  advancedCount = 0,
  activeCount = 0,
  onClear,
  actions,
  chips,
  className,
}: ListToolbarProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  return (
    <PanelCard padding="sm" className={cn("space-y-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {activeCount > 0 && (
            <span className="text-xs text-ink-muted">已应用 {activeCount} 项筛选</span>
          )}
          {activeCount > 0 && onClear && (
            <button
              type="button"
              onClick={onClear}
              className="rounded-control px-2 py-1 text-xs font-medium text-brand-primary hover:bg-brand-primary/5"
            >
              清除筛选
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {advanced && (
            <button
              type="button"
              onClick={() => setAdvancedOpen((value) => !value)}
              aria-expanded={advancedOpen}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2.5 text-sm text-ink-secondary transition-colors max-sm:min-h-11",
                "hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40"
              )}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              {advancedOpen ? "收起高级筛选" : "高级筛选"}
              {advancedCount > 0 && (
                <span className="rounded-full bg-surface-muted px-1.5 text-xs tabular-nums text-ink-muted">
                  {advancedCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">{children}</div>

      {advanced && advancedOpen && (
        <div className="grid gap-3 border-t border-line pt-4 md:grid-cols-2 xl:grid-cols-4">
          {advanced}
        </div>
      )}

      {chips}
    </PanelCard>
  );
}
