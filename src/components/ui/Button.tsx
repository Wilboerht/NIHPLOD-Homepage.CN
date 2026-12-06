"use client";

import { ButtonHTMLAttributes, ForwardedRef, forwardRef, ReactNode } from "react";
import { Slot as SlotPrimitive } from "radix-ui";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?:
    "primary" | "secondary" | "outline" | "ghost" | "danger" | "danger-outline" | "warning-outline";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  /** 将按钮样式合并到唯一子元素（如 Link），避免 <a><button> 非法嵌套 */
  asChild?: boolean;
}

/**
 * 通用按钮组件
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "md",
      loading = false,
      leftIcon,
      rightIcon,
      asChild = false,
      disabled,
      children,
      ...props
    },
    ref
  ) => {
    const baseStyles =
      "inline-flex items-center justify-center gap-[var(--btn-gap,0.5rem)] rounded-control font-medium tracking-[var(--btn-tracking,0.025em)] transition-all active:scale-[var(--btn-active-scale,0.98)] active:translate-y-[var(--btn-active-y,0px)] focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 disabled:active:translate-y-0";

    const variantStyles = {
      primary: "bg-brand-primary text-white hover:bg-brand-primary/90",
      secondary: "bg-brand-charcoal/10 text-ink hover:bg-brand-charcoal/15",
      outline: "border border-line-strong bg-surface text-ink/80 hover:bg-surface-muted",
      ghost: "text-ink/80 hover:bg-surface-hover hover:text-ink",
      danger:
        "bg-status-danger-fg text-white hover:bg-status-danger-strong focus-visible:ring-status-danger-fg/40",
      "danger-outline":
        "border border-status-danger-line bg-surface text-status-danger-fg hover:bg-status-danger-soft focus-visible:ring-status-danger-fg/40",
      "warning-outline":
        "border border-status-warning-line bg-surface text-status-warning-strong hover:bg-status-warning-soft focus-visible:ring-status-warning-fg/40",
    };

    const sizeStyles = {
      sm: "h-[var(--btn-h-sm,2.25rem)] max-sm:min-h-11 px-[var(--btn-px-sm,0.75rem)] text-sm",
      md: "h-[var(--btn-h-md,2.75rem)] max-sm:min-h-11 px-[var(--btn-px-md,1rem)] text-sm",
      lg: "h-[var(--btn-h-lg,3rem)] max-sm:min-h-11 px-[var(--btn-px-lg,1.5rem)] text-[length:var(--btn-font-lg,1rem)]",
    };

    const classes = cn(baseStyles, variantStyles[variant], sizeStyles[size], className);

    if (asChild) {
      // asChild：由子元素（如 Link）承载样式；loading/disabled 不注入子元素，交由调用方处理
      return (
        <SlotPrimitive.Root
          ref={ref as ForwardedRef<HTMLElement>}
          className={classes}
          aria-busy={loading || undefined}
          {...props}
        >
          {!loading && leftIcon && <span className="flex-shrink-0">{leftIcon}</span>}
          <SlotPrimitive.Slottable>{children}</SlotPrimitive.Slottable>
          {!loading && rightIcon && <span className="flex-shrink-0">{rightIcon}</span>}
        </SlotPrimitive.Root>
      );
    }

    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={classes}
        {...props}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : leftIcon ? (
          <span className="flex-shrink-0">{leftIcon}</span>
        ) : null}
        {children}
        {!loading && rightIcon && <span className="flex-shrink-0">{rightIcon}</span>}
      </button>
    );
  }
);

Button.displayName = "Button";
