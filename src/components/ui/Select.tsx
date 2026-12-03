"use client";

import { SelectHTMLAttributes, forwardRef, useId } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "children" | "size"> {
  label?: string;
  error?: string;
  hint?: string;
  options: SelectOption[];
  placeholder?: string;
  /** 控件尺寸：sm 用于列表工具栏/紧凑表格筛选 */
  size?: "sm" | "md";
}

/**
 * 下拉选择组件
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  (
    { className, label, error, hint, options, placeholder, size = "md", id, required, ...props },
    ref
  ) => {
    // 未显式传 id 时自动生成，保证 label 与错误提示可正确关联
    const generatedId = useId();
    const selectId = id ?? generatedId;
    const errorId = `${selectId}-error`;
    const hintId = `${selectId}-hint`;
    const describedBy = error ? errorId : hint ? hintId : undefined;
    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={selectId}
            className="mb-1.5 block text-sm font-medium text-brand-charcoal/80"
          >
            {label}
            {required && (
              <span className="ml-0.5 text-status-danger-fg" aria-hidden="true">
                *
              </span>
            )}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            id={selectId}
            required={required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cn(
              "w-full appearance-none rounded-lg border border-line-strong bg-white text-brand-charcoal transition-colors",
              "focus:border-brand-primary focus:outline-none focus:ring-2 focus:ring-brand-primary/20",
              "disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted",
              size === "sm"
                ? "h-7 px-2.5 py-1 pr-8 text-sm"
                : "h-[var(--control-h,auto)] px-[var(--control-px,1rem)] py-[var(--control-py,0.625rem)] pr-10 text-[length:var(--control-font-size,inherit)] leading-[var(--control-leading,1.6)]",
              error &&
                "border-status-danger-fg focus:border-status-danger-fg focus:ring-status-danger-fg/25",
              className
            )}
            {...props}
          >
            {placeholder && (
              <option value="" disabled>
                {placeholder}
              </option>
            )}
            {options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
        </div>
        {error ? (
          <p id={errorId} className="mt-1.5 text-sm text-status-danger-fg">
            {error}
          </p>
        ) : hint ? (
          <p id={hintId} className="mt-1.5 text-xs text-ink-muted">
            {hint}
          </p>
        ) : null}
      </div>
    );
  }
);

Select.displayName = "Select";
