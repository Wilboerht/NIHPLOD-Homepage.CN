"use client";

import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { ErrorState } from "@/components/admin/ErrorState";
import { Button } from "@/components/ui/Button";
import { apiConsole } from "@/lib/logger";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    apiConsole.error("管理端页面渲染异常:", error);
  }, [error]);

  return (
    <div className="py-10">
      <ErrorState
        title="页面加载失败"
        description={
          <span>
            请稍后重试。如果问题持续存在，请将错误编号反馈给技术团队。
            {error.digest && (
              <span className="mt-1 block font-mono text-xs text-ink-muted">
                错误编号：{error.digest}
              </span>
            )}
          </span>
        }
        icon={<AlertTriangle className="h-6 w-6" aria-hidden="true" />}
        action={
          <Button onClick={reset} leftIcon={<RefreshCw className="h-4 w-4" />}>
            重新加载
          </Button>
        }
      />
    </div>
  );
}
