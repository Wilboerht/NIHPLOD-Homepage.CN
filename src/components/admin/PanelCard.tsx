import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

export type PanelCardPadding = "none" | "sm" | "md" | "lg";
export type PanelCardTone = "default" | "muted" | "danger" | "warning" | "success" | "info";

interface PanelCardProps {
  title?: ReactNode;
  description?: ReactNode;
  /** 标题右侧操作区 */
  action?: ReactNode;
  footer?: ReactNode;
  /** none=表格/全幅容器；sm/md=16px（默认）；lg=16/20px（sm 断点起 20px） */
  padding?: PanelCardPadding;
  /** 消息型卡片色调；包含表格等复杂内容时保持 default */
  tone?: PanelCardTone;
  titleAs?: "h2" | "h3";
  titleRef?: Ref<HTMLHeadingElement>;
  titleProps?: HTMLAttributes<HTMLHeadingElement>;
  titleClassName?: string;
  descriptionClassName?: string;
  headerClassName?: string;
  bodyClassName?: string;
  footerClassName?: string;
  className?: string;
  children: ReactNode;
}

const paddingCls: Record<PanelCardPadding, string> = {
  none: "",
  sm: "p-4",
  md: "p-4",
  lg: "p-4 sm:p-5",
};

const toneCls: Record<PanelCardTone, string> = {
  default: "bg-surface ring-1 ring-line",
  muted: "bg-surface-subtle ring-1 ring-line",
  danger: "border border-status-danger-line bg-status-danger-soft text-status-danger-strong",
  warning: "border border-status-warning-line bg-status-warning-soft text-status-warning-strong",
  success: "border border-status-success-line bg-status-success-soft text-status-success-strong",
  info: "border border-status-info-line bg-status-info-soft text-status-info-strong",
};

/**
 * 管理端通用面板卡片：描边卡片（白底 + 细边框），标题区 + 内容区 + 可选操作区/底部区。
 * 页面级容器统一使用本组件，避免散落的 `rounded-card border border-line bg-surface`。
 */
export function PanelCard({
  title,
  description,
  action,
  footer,
  padding = "md",
  tone = "default",
  titleAs = "h2",
  titleRef,
  titleProps,
  titleClassName,
  descriptionClassName,
  headerClassName,
  bodyClassName,
  footerClassName,
  className,
  children,
}: PanelCardProps) {
  const Heading = titleAs;
  const hasHeader = Boolean(title || description || action);
  const flush = padding === "none";

  return (
    <section
      className={cn(
        "rounded-card",
        toneCls[tone],
        paddingCls[padding],
        flush && "overflow-hidden",
        className
      )}
    >
      {hasHeader && (
        <div
          className={cn(
            "mb-4 flex flex-wrap items-start justify-between gap-3",
            flush && "px-4 pt-4 sm:px-5 sm:pt-5",
            headerClassName
          )}
        >
          <div className="min-w-0">
            {title && (
              <Heading
                ref={titleRef}
                {...titleProps}
                className={cn(
                  "text-base font-medium leading-snug text-ink",
                  titleClassName,
                  titleProps?.className
                )}
              >
                {title}
              </Heading>
            )}
            {description && (
              <p className={cn("mt-1 text-sm text-ink-muted", descriptionClassName)}>
                {description}
              </p>
            )}
          </div>
          {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}

      {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}

      {footer && (
        <div
          className={cn(
            "border-t border-line",
            flush ? "px-4 py-3 sm:px-5" : "mt-4 pt-3",
            footerClassName
          )}
        >
          {footer}
        </div>
      )}
    </section>
  );
}
