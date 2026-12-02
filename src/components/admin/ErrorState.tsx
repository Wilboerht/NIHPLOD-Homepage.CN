import type { ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { PanelCard } from "./PanelCard";

interface ErrorStateProps {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

/**
 * 页面/列表级错误态：卡片居中布局，统一「加载失败 + 重试」结构。
 */
export function ErrorState({
  title = "加载失败",
  description,
  action,
  icon,
  className,
}: ErrorStateProps) {
  return (
    <div role="alert">
      <PanelCard
        padding="none"
        className={cn(
          "flex flex-col items-center justify-center gap-3 px-6 py-12 text-center",
          className
        )}
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-status-danger-soft text-status-danger-fg">
          {icon ?? <AlertTriangle className="h-6 w-6" aria-hidden="true" />}
        </div>
        <div>
          <p className="text-sm font-medium text-brand-charcoal/70">{title}</p>
          {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        </div>
        {action && <div className="mt-1">{action}</div>}
      </PanelCard>
    </div>
  );
}

interface InlineErrorProps {
  message: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

/**
 * 页内错误条：用于页面顶部/表单区块的加载或提交失败提示。
 */
export function InlineError({
  message,
  onRetry,
  retryLabel = "重试",
  className,
}: InlineErrorProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border border-status-danger-line bg-status-danger-soft px-3 py-2 text-sm text-status-danger-strong",
        className
      )}
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <Button
          variant="outline"
          size="sm"
          onClick={onRetry}
          leftIcon={<RefreshCw className="h-4 w-4" />}
        >
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
