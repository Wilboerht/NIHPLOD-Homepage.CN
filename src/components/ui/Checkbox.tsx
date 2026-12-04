"use client";

/**
 * Checkbox 复选框组件
 *
 * 受控组件，支持 label、描述、禁用、错误态。
 *
 * @example
 * ```tsx
 * <Checkbox
 *   checked={checked}
 *   onChange={setChecked}
 *   label="同意协议"
 *   description="阅读并同意用户协议"
 * />
 * ```
 */
import { InputHTMLAttributes, ReactNode, forwardRef, useId } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
  label?: ReactNode;
  description?: string;
  error?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  ({ label, description, error, checked = false, onChange, disabled, id, ...props }, ref) => {
    const autoId = useId();
    const inputId = id || autoId;

    return (
      <div className="w-full">
        <label
          htmlFor={inputId}
          className={cn(
            "flex cursor-pointer items-start gap-2.5",
            disabled && "cursor-not-allowed opacity-60"
          )}
        >
          <span className="relative mt-0.5 inline-flex flex-shrink-0">
            <input
              ref={ref}
              type="checkbox"
              id={inputId}
              checked={checked}
              onChange={(e) => onChange?.(e.target.checked)}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              {...props}
              className="peer h-[var(--checkbox-size,18px)] w-[var(--checkbox-size,18px)] appearance-none rounded-[4px] border border-brand-charcoal/30 bg-white transition-colors checked:border-brand-primary checked:bg-brand-primary hover:border-brand-charcoal/45 focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40 focus-visible:ring-offset-1 disabled:cursor-not-allowed"
            />
            <Check
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 text-white opacity-0 transition-opacity peer-checked:opacity-100"
              strokeWidth={2.5}
            />
          </span>
          {(label || description) && (
            <span className="flex-1">
              {label && (
                <span className="block text-sm font-medium text-brand-charcoal">{label}</span>
              )}
              {description && <span className="block text-xs text-ink-muted">{description}</span>}
            </span>
          )}
        </label>
        {error && <p className="mt-1 pl-6 text-sm text-status-danger-fg">{error}</p>}
      </div>
    );
  }
);

Checkbox.displayName = "Checkbox";
