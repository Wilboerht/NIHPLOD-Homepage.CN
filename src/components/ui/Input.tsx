"use client";

import { InputHTMLAttributes, ReactNode, forwardRef, useId } from "react";
import { cn } from "@/lib/utils";

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  /** 输入框右侧附加内容（如密码可见按钮） */
  rightElement?: ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, error, hint, rightElement, id, disabled, required, ...props }, ref) => {
    // 未显式传 id 时自动生成，保证 label 与错误提示可正确关联
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = `${inputId}-error`;
    const hintId = `${inputId}-hint`;
    const describedBy = error ? errorId : hint ? hintId : undefined;
    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={inputId}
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
          <input
            ref={ref}
            id={inputId}
            disabled={disabled}
            required={required}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cn(
              "h-[var(--control-h,auto)] w-full rounded-lg border bg-white px-[var(--control-px,1rem)] py-[var(--control-py,0.625rem)] text-[length:var(--control-font-size,inherit)] leading-[var(--control-leading,1.6)] text-brand-charcoal transition-colors",
              "placeholder:text-ink-muted",
              "focus:outline-none focus:ring-2",
              error
                ? "border-status-danger-fg focus:border-status-danger-fg focus:ring-status-danger-fg/25"
                : "border-line-strong focus:border-brand-primary focus:ring-brand-primary/20",
              disabled && "cursor-not-allowed bg-surface-muted opacity-50",
              rightElement && "pr-12",
              className
            )}
            {...props}
          />
          {rightElement && (
            <div className="absolute right-1 top-1/2 -translate-y-1/2">{rightElement}</div>
          )}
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

Input.displayName = "Input";
