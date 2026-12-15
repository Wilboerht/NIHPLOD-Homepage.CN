"use client";

import { useState } from "react";
import { AlertTriangle, Copy, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { getErrorDetails } from "@/lib/error-details";
import { ErrorState } from "./ErrorState";

interface AdminErrorViewProps {
  error: unknown;
  retry?: () => void;
  title?: string;
  description?: string;
}

export function AdminErrorView({
  error,
  retry,
  title = "页面加载失败",
  description = "请稍后重试。如果问题持续存在，请将错误编号反馈给技术团队。",
}: AdminErrorViewProps) {
  const details = getErrorDetails(error);
  const [copied, setCopied] = useState(false);

  const copyDigest = async () => {
    if (!details.digest) return;
    try {
      await navigator.clipboard.writeText(details.digest);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="py-10">
      <ErrorState
        title={title}
        description={
          <span>
            {description}
            {details.digest && (
              <span className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-xs text-ink-muted">
                <span>错误编号：{details.digest}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void copyDigest()}
                  leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  {copied ? "已复制" : "复制"}
                </Button>
              </span>
            )}
          </span>
        }
        icon={<AlertTriangle className="h-6 w-6" aria-hidden="true" />}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {retry && (
              <Button
                type="button"
                onClick={retry}
                leftIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
              >
                重试
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => window.location.reload()}
              leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
            >
              刷新页面
            </Button>
          </div>
        }
      />
      {process.env.NODE_ENV === "development" && (details.message || details.stack) && (
        <details className="mt-4 rounded-control border border-line bg-surface-subtle p-3 text-xs text-ink-secondary">
          <summary className="cursor-pointer font-medium text-ink">
            技术详情（仅开发环境显示）
          </summary>
          {details.message && (
            <p className="mt-2 whitespace-pre-wrap break-words font-mono">
              {details.name}: {details.message}
            </p>
          )}
          {details.stack && (
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-ink-muted">
              {details.stack}
            </pre>
          )}
        </details>
      )}
    </div>
  );
}
