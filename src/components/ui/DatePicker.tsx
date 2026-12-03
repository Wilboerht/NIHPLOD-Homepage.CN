"use client";

/**
 * DatePicker 日期选择组件
 *
 * 基于原生 date input 的封装：label、错误态、必填标识、范围限制。
 * 移动端自动使用系统原生日期选择器。
 *
 * @example
 * ```tsx
 * <DatePicker
 *   label="开始日期"
 *   value={startDate}
 *   onChange={setStartDate}
 *   min="2026-01-01"
 * />
 * ```
 */
import { forwardRef, InputHTMLAttributes, useId } from "react";
import { Calendar } from "lucide-react";
import { cn } from "@/lib/utils";

interface DatePickerProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
  label?: string;
  error?: string;
  hint?: string;
  value?: string;
  onChange?: (value: string) => void;
}

export const DatePicker = forwardRef<HTMLInputElement, DatePickerProps>(
  (
    { className, label, error, hint, value, onChange, id, required, disabled, min, max, ...props },
    ref
  ) => {
    // 未显式传 id 时自动生成，保证 label 与错误提示可正确关联
    const generatedId = useId();
    const dateId = id ?? generatedId;
    const errorId = `${dateId}-error`;
    const hintId = `${dateId}-hint`;
    const describedBy = error ? errorId : hint ? hintId : undefined;

    return (
      <div className="w-full">
        {label && (
          <label htmlFor={dateId} className="mb-1.5 block text-sm font-medium text-brand-charcoal/80">
            {label}
            {required && (
              <span className="ml-0.5 text-status-danger-fg" aria-hidden="true">
                *
              </span>
            )}
          </label>
        )}
        <div className="relative">
          <input
            ref={ref}
            type="date"
            id={dateId}
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
            disabled={disabled}
            required={required}
            min={min}
            max={max}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cn(
              "h-[var(--control-h,auto)] w-full rounded-lg border bg-white px-[var(--control-px,1rem)] py-[var(--control-py,0.625rem)] pr-10 text-[length:var(--control-font-size,inherit)] leading-[var(--control-leading,1.6)] text-brand-charcoal transition-colors",
              "focus:outline-none focus:ring-1",
              error
                ? "border-status-danger-fg focus:border-status-danger-fg focus:ring-status-danger-fg"
                : "border-line-strong focus:border-brand-primary focus:ring-brand-primary",
              "disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-50",
              "dark:[color-scheme:light]",
              !value && "text-transparent", // 隐藏浏览器默认日期格式，显示自定义占位
              className
            )}
            {...props}
          />
          {/* 空值时的自定义占位文本（原生 date input 不支持 placeholder） */}
          {!value && !disabled && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-[var(--control-px,1rem)] top-1/2 -translate-y-1/2 text-ink-muted"
            >
              {props.placeholder || "选择日期"}
            </span>
          )}
          <Calendar
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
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

DatePicker.displayName = "DatePicker";
