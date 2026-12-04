import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface StaticTableProps {
  children: ReactNode;
  /** 表格最小宽度；窄屏容器横向滚动，不压缩列 */
  minWidth?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * 只读静态表格：用于弹窗/详情/预览等不需要分页、排序、空态的表格。
 * 统一表头、单元格、行分隔线样式；数据列表仍应使用 DataTable。
 */
export function StaticTable({ children, minWidth, ariaLabel, className }: StaticTableProps) {
  return (
    <div className="overflow-x-auto">
      <table
        aria-label={ariaLabel}
        className={cn(
          "w-full text-sm",
          "[&_thead]:border-b [&_thead]:border-line [&_thead]:bg-surface-muted [&_thead]:text-left [&_thead]:text-xs [&_thead]:text-ink-muted",
          "[&_th:last-child]:pr-0 [&_th]:py-2 [&_th]:pr-3 [&_th]:font-medium",
          "[&_tbody_tr:last-child]:border-0 [&_tbody_tr]:border-b [&_tbody_tr]:border-line-subtle",
          "[&_td:last-child]:pr-0 [&_td]:py-2 [&_td]:pr-3",
          className
        )}
        style={minWidth ? { minWidth } : undefined}
      >
        {children}
      </table>
    </div>
  );
}
