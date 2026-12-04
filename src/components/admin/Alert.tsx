import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export type AlertTone = "neutral" | "info" | "success" | "warning" | "danger";

const toneCls: Record<AlertTone, string> = {
  neutral: "border-line bg-surface-subtle text-ink",
  info: "border-status-info-line bg-status-info-soft text-status-info-strong",
  success: "border-status-success-line bg-status-success-soft text-status-success-strong",
  warning: "border-status-warning-line bg-status-warning-soft text-status-warning-strong",
  danger: "border-status-danger-line bg-status-danger-soft text-status-danger-strong",
};

const iconCls: Record<AlertTone, string> = {
  neutral: "text-ink-muted",
  info: "text-status-info-fg",
  success: "text-status-success-fg",
  warning: "text-status-warning-fg",
  danger: "text-status-danger-fg",
};

const defaultIcon: Record<AlertTone, ReactNode> = {
  neutral: <Info aria-hidden="true" />,
  info: <Info aria-hidden="true" />,
  success: <CheckCircle2 aria-hidden="true" />,
  warning: <AlertTriangle aria-hidden="true" />,
  danger: <ShieldAlert aria-hidden="true" />,
};

interface AlertProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  /** 覆盖默认图标；传 null 可隐藏图标 */
  icon?: ReactNode | null;
  action?: ReactNode;
  density?: "sm" | "md";
  className?: string;
  /** 内容区附加样式（保留原容器的 flex/space-y 等布局） */
  bodyClassName?: string;
  role?: "alert" | "status";
  id?: string;
}

/**
 * 管理端统一提示条：替代手写 `rounded-control border border-status-*-line bg-status-*-soft`。
 * - 文案型提示默认 md：px-3.5 py-3 text-sm
 * - 紧凑/表内提示用 sm：px-3 py-2 text-xs
 * - warning/danger 默认 role="alert"，其余 role="status"
 */
export function Alert({
  tone = "info",
  title,
  children,
  icon,
  action,
  density = "md",
  className,
  bodyClassName,
  role,
  id,
}: AlertProps) {
  const resolvedIcon = icon === null ? null : (icon ?? defaultIcon[tone]);
  const resolvedRole = role ?? (tone === "warning" || tone === "danger" ? "alert" : "status");

  return (
    <div
      id={id}
      role={resolvedRole}
      className={cn(
        "flex items-start gap-2.5 rounded-control border",
        density === "sm" ? "px-3 py-2 text-xs" : "px-3.5 py-3 text-sm",
        toneCls[tone],
        className
      )}
    >
      {resolvedIcon && (
        <span
          className={cn("mt-0.5 flex shrink-0 [&_svg]:h-4 [&_svg]:w-4", iconCls[tone])}
          aria-hidden="true"
        >
          {resolvedIcon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title && <p className={cn("font-medium", density === "sm" && "text-xs")}>{title}</p>}
        {children && (
          <div
            className={cn(title && "mt-0.5", density === "md" && "leading-relaxed", bodyClassName)}
          >
            {children}
          </div>
        )}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
