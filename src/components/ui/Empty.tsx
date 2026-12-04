"use client";

/**
 * Empty 空状态组件
 *
 * 管理端采用 Co-data 风格的扁平虚线空态；表格单元格内使用 plain 变体，
 * 避免在表格中再套一层描边容器。
 */
import { ReactNode } from "react";
import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

interface EmptyProps {
  title?: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  /** dashed：页面/卡片内；plain：表格单元格；card：旧的居中圆形图标样式 */
  variant?: "dashed" | "plain" | "card";
  className?: string;
}

export function Empty({
  title = "暂无数据",
  description,
  icon,
  action,
  variant = "dashed",
  className,
}: EmptyProps) {
  if (variant === "card") {
    return (
      <div
        className={cn(
          "flex flex-col items-center justify-center gap-3 px-6 py-16 text-center",
          className
        )}
      >
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-muted">
          {icon || <Inbox className="h-8 w-8 text-ink-muted" />}
        </div>
        <div>
          <p className="text-base font-medium text-ink">{title}</p>
          {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        </div>
        {action && <div className="mt-2">{action}</div>}
      </div>
    );
  }

  const plain = variant === "plain";

  return (
    <div
      role="status"
      className={cn(
        "flex flex-col items-center justify-center gap-2 text-center",
        plain
          ? "px-4 py-8"
          : "rounded-card border border-dashed border-line-strong bg-surface px-6 py-10",
        className
      )}
    >
      {icon && (
        <span className="flex h-8 w-8 items-center justify-center text-ink-muted [&_svg]:h-5 [&_svg]:w-5">
          {icon}
        </span>
      )}
      <p className="text-sm font-medium text-ink">{title}</p>
      {description && <p className="max-w-md text-sm text-ink-muted">{description}</p>}
      {action && (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{action}</div>
      )}
    </div>
  );
}
