"use client";

import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

interface TableCheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: string;
}

/**
 * 表格 / 列表批量勾选框：统一原生 checkbox 的尺寸、描边、焦点环与 indeterminate 行为。
 * 表格外的表单勾选请使用 `@/components/ui/Checkbox`。
 */
export const TableCheckbox = forwardRef<HTMLInputElement, TableCheckboxProps>(
  ({ className, label, ...props }, ref) => (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      className={cn(
        "h-4 w-4 cursor-pointer rounded-[4px] border border-brand-charcoal/30 bg-surface accent-brand-primary transition-colors hover:border-brand-charcoal/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-40",
        className
      )}
      {...props}
    />
  )
);

TableCheckbox.displayName = "TableCheckbox";
