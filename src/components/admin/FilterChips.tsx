"use client";

import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FilterChipItem {
  key: string;
  label: string;
  onRemove: () => void;
}

interface FilterChipsProps {
  items: FilterChipItem[];
  onClearAll?: () => void;
  className?: string;
}

/**
 * 当前筛选条件摘要：逐项移除，便于确认 URL 状态。
 */
export function FilterChips({ items, onClearAll, className }: FilterChipsProps) {
  if (items.length === 0) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <span className="text-xs text-ink-muted">当前筛选</span>
      {items.map((item) => (
        <span
          key={item.key}
          className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-muted py-1 pl-2.5 pr-1 text-xs text-ink-secondary ring-1 ring-inset ring-line"
        >
          <span className="truncate">{item.label}</span>
          <button
            type="button"
            onClick={item.onRemove}
            aria-label={`移除筛选：${item.label}`}
            className="flex h-5 w-5 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink max-sm:min-h-11 max-sm:min-w-11"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      {onClearAll && (
        <button
          type="button"
          onClick={onClearAll}
          className="rounded-control px-2 py-1 text-xs font-medium text-brand-primary hover:bg-brand-primary/5"
        >
          全部清除
        </button>
      )}
    </div>
  );
}
