"use client";

import { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type BadgeVariant =
  | "default"
  | "primary"
  | "secondary"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral"
  | "outline";

interface BadgeProps {
  children: ReactNode;
  variant?: BadgeVariant;
  size?: "sm" | "md";
  className?: string;
  title?: string;
}

const variantStyles: Record<BadgeVariant, string> = {
  default: "bg-brand-charcoal/5 text-ink ring-1 ring-inset ring-line",
  primary: "bg-brand-primary/10 text-brand-primary ring-1 ring-inset ring-brand-primary/15",
  secondary: "bg-brand-charcoal/5 text-ink-secondary ring-1 ring-inset ring-line",
  success:
    "bg-status-success-soft text-status-success-fg ring-1 ring-inset ring-status-success-line",
  warning:
    "bg-status-warning-soft text-status-warning-fg ring-1 ring-inset ring-status-warning-line",
  danger: "bg-status-danger-soft text-status-danger-fg ring-1 ring-inset ring-status-danger-line",
  info: "bg-status-info-soft text-status-info-fg ring-1 ring-inset ring-status-info-line",
  neutral:
    "bg-status-neutral-soft text-status-neutral-fg ring-1 ring-inset ring-status-neutral-line",
  outline: "border border-line-strong text-ink-secondary bg-transparent",
};

const sizeStyles = {
  sm: "h-5 px-2 text-xs",
  md: "h-6 px-2.5 text-xs",
};

/**
 * 状态徽章组件
 */
export function Badge({
  children,
  variant = "default",
  size = "sm",
  className,
  title,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full border border-transparent font-medium",
        variantStyles[variant],
        sizeStyles[size],
        className
      )}
    >
      {children}
    </span>
  );
}

/**
 * 圆点徽章组件
 */
export function DotBadge({
  children,
  color = "gray",
  className,
}: {
  children: ReactNode;
  color?: "gray" | "green" | "yellow" | "red" | "primary";
  className?: string;
}) {
  const dotColors = {
    gray: "bg-brand-charcoal/40",
    green: "bg-status-success-fg",
    yellow: "bg-status-warning-fg",
    red: "bg-status-danger-fg",
    primary: "bg-brand-primary",
  };

  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", className)}>
      <span className={cn("h-2 w-2 rounded-full", dotColors[color])} />
      {children}
    </span>
  );
}
