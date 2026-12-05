"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
  showTotal?: boolean;
  className?: string;
  /** 每页条数选择（可选）。传了 onPageSizeChange 才显示选择器 */
  onPageSizeChange?: (pageSize: number) => void;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * 管理端紧凑分页：共 N 条 · 第 X / Y 页 · 每页选择 · 上一页/下一页。
 * 视觉对齐 Co-data，不再堆叠大量页码胶囊。
 */
export function Pagination({
  page,
  pageSize,
  total,
  onChange,
  showTotal = true,
  className,
  onPageSizeChange,
}: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total === 0 && !onPageSizeChange) return null;

  const controlCls =
    "flex h-8 min-w-8 items-center justify-center rounded-control border border-line-strong bg-surface text-ink-secondary transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <nav
      aria-label="分页"
      className={cn("flex flex-wrap items-center justify-between gap-3", className)}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
        {showTotal && <span className="tabular-nums">共 {total.toLocaleString("zh-CN")} 条</span>}
        {onPageSizeChange && (
          <label className="flex items-center gap-1.5">
            <span>每页</span>
            <select
              value={pageSize}
              onChange={(event) => onPageSizeChange(Number(event.target.value))}
              className="h-8 rounded-control border border-line-strong bg-surface px-2 text-sm text-ink focus:border-brand-primary focus:outline-none focus:ring-[length:var(--focus-ring-width,2px)] focus:ring-brand-primary/20 max-sm:h-11"
              aria-label="每页条数"
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            <span>条</span>
          </label>
        )}
      </div>

      <div className="flex items-center gap-2">
        <span className="text-sm tabular-nums text-ink-muted">
          第 {page} / {totalPages} 页
        </span>
        <button
          type="button"
          onClick={() => onChange(page - 1)}
          disabled={page <= 1}
          className={cn(controlCls, "max-sm:min-h-11 max-sm:min-w-11")}
          aria-label="上一页"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onChange(page + 1)}
          disabled={page >= totalPages}
          className={cn(controlCls, "max-sm:min-h-11 max-sm:min-w-11")}
          aria-label="下一页"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
