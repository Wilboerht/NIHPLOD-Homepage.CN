"use client";

import { useState, type ReactNode } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { PanelCard } from "./PanelCard";

interface ListToolbarProps {
  children: ReactNode;
  /** 标题区（如域中心页签），渲染在筛选行上方 */
  heading?: ReactNode;
  /** 高级筛选内容；提供后自动显示展开按钮 */
  advanced?: ReactNode;
  /** 高级筛选已生效数量 */
  advancedCount?: number;
  /** 当前所有筛选数量；>0 时显示清除 */
  activeCount?: number;
  onClear?: () => void;
  /** 右侧操作（分段筛选/导出/刷新等） */
  actions?: ReactNode;
  /** 筛选下方的 chips */
  chips?: ReactNode;
  className?: string;
}

/**
 * 列表筛选工具栏：常驻筛选单行排列，低频筛选收进「高级筛选」，
 * 清除与操作区靠右；统一页面视觉与交互节奏，避免每页手写工具条。
 */
export function ListToolbar({
  children,
  heading,
  advanced,
  advancedCount = 0,
  activeCount = 0,
  onClear,
  actions,
  chips,
  className,
}: ListToolbarProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const showClear = activeCount > 0 && Boolean(onClear);

  return (
    <PanelCard padding="sm" className={cn("space-y-3", className)}>
      {heading && <div className="border-b border-line pb-3">{heading}</div>}

      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>

        {(actions || advanced || showClear) && (
          <div className="flex flex-wrap items-center gap-2 md:ml-auto">
            {actions}
            {showClear && (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<X className="h-4 w-4" />}
                onClick={onClear}
              >
                清除筛选
              </Button>
            )}
            {advanced && (
              <button
                type="button"
                onClick={() => setAdvancedOpen((value) => !value)}
                aria-expanded={advancedOpen}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2.5 text-sm text-ink-secondary transition-colors max-sm:min-h-11",
                  "hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                )}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                {advancedOpen ? "收起高级筛选" : "高级筛选"}
                {advancedCount > 0 && (
                  <span className="rounded-full bg-brand-primary/10 px-1.5 text-xs tabular-nums text-brand-primary">
                    {advancedCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {advanced && advancedOpen && (
        <div className="grid gap-3 border-t border-line pt-3 md:grid-cols-2 xl:grid-cols-4">
          {advanced}
        </div>
      )}

      {chips}
    </PanelCard>
  );
}
