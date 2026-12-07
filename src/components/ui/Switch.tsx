"use client";

import { forwardRef, InputHTMLAttributes, useId } from "react";
import { cn } from "@/lib/utils";

interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
  label?: string;
  /** 无可见 label 时的无障碍名称（如紧凑工具栏开关） */
  ariaLabel?: string;
  description?: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
}

/**
 * 开关切换组件
 */
export const Switch = forwardRef<HTMLInputElement, SwitchProps>(
  (
    { className, label, ariaLabel, description, checked = false, onChange, disabled, id, ...props },
    ref
  ) => {
    // 未显式传 id 时自动生成，使 label 点击可切换开关
    const generatedId = useId();
    const switchId = id ?? generatedId;
    const handleChange = () => {
      if (!disabled && onChange) {
        onChange(!checked);
      }
    };

    return (
      <div className={cn("flex items-start gap-3", className)}>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={ariaLabel ?? label}
          disabled={disabled}
          onClick={handleChange}
          className={cn(
            "relative inline-flex h-[18px] w-8 flex-shrink-0 cursor-pointer rounded-full border border-transparent transition-colors duration-base",
            "focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2",
            "disabled:cursor-not-allowed disabled:opacity-50",
            checked ? "bg-brand-primary" : "bg-brand-charcoal/15"
          )}
        >
          <span
            className={cn(
              "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-base",
              checked ? "translate-x-[14px]" : "translate-x-0"
            )}
          />
        </button>

        {/* 隐藏的原生 input 用于表单提交（不参与 Tab 聚焦，避免幽灵焦点） */}
        <input
          ref={ref}
          type="checkbox"
          id={switchId}
          checked={checked}
          onChange={() => onChange?.(!checked)}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          {...props}
        />

        {(label || description) && (
          <div className="flex-1">
            {label && (
              <label
                htmlFor={switchId}
                className={cn(
                  "text-sm font-medium text-ink",
                  disabled && "cursor-not-allowed opacity-50"
                )}
              >
                {label}
              </label>
            )}
            {description && <p className="text-xs text-ink-muted">{description}</p>}
          </div>
        )}
      </div>
    );
  }
);

Switch.displayName = "Switch";
