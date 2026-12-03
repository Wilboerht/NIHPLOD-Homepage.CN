import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  /** 右侧计数胶囊 */
  count?: number;
  icon?: ReactNode;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  /** 当前值允许为任意字符串（列表筛选通常来自 URL），选中项由 options 匹配 */
  value: string;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  className?: string;
}

const sizeCls = {
  sm: "min-h-9 px-2.5 text-xs sm:h-full sm:min-h-0",
  md: "min-h-9 px-2.5 text-sm sm:h-full sm:min-h-0",
};

/**
 * 管理端统一下拉筛选分段控件：
 * 与 AdminHubTabs 视觉一致（灰底容器 + 白色选中胶囊），禁止页面再手写 aria-pressed 胶囊组。
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "flex min-h-11 flex-wrap items-center gap-1 bg-surface-muted p-1",
        size === "sm"
          ? "rounded-lg sm:h-7 sm:min-h-0 sm:p-[3px]"
          : "rounded-xl sm:h-8 sm:min-h-0 sm:rounded-lg sm:p-[3px]",
        className
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            disabled={option.disabled}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex items-center gap-1.5 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40",
              sizeCls[size],
              active
                ? "bg-white font-medium text-brand-charcoal shadow-sm"
                : "text-ink-muted hover:bg-white/70 hover:text-brand-charcoal",
              option.disabled && "cursor-not-allowed opacity-50"
            )}
          >
            {option.icon}
            <span className="whitespace-nowrap">{option.label}</span>
            {typeof option.count === "number" && (
              <span
                className={cn(
                  "min-w-[1.25rem] rounded-full px-1.5 py-0.5 text-center text-xs tabular-nums",
                  active
                    ? "bg-brand-primary/10 text-brand-primary"
                    : "bg-surface-hover text-ink-muted"
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
