import type { ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { Alert } from "./Alert";

interface ErrorStateProps {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}

/**
 * 页面/列表级错误态：Co-data 风格的扁平错误条，保持信息密度。
 */
export function ErrorState({
  title = "加载失败",
  description,
  action,
  icon,
  className,
}: ErrorStateProps) {
  return (
    <div className={cn("w-full", className)}>
      <Alert
        tone="danger"
        title={title}
        icon={icon ?? <AlertTriangle aria-hidden="true" />}
        action={action}
        role="alert"
      >
        {description}
      </Alert>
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
    <Alert
      tone="danger"
      density="sm"
      className={cn("items-center", className)}
      action={
        onRetry ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            {retryLabel}
          </Button>
        ) : undefined
      }
    >
      {message}
    </Alert>
  );
}
