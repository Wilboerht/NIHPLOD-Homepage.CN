"use client";

/**
 * 全局错误页
 * - ChunkLoadError（部署后旧页面引用的路由 chunk 已被替换/清除而 404）：
 *   自动整页刷新一次自愈，用户无感拿到新版本；30 秒冷却防止刷新循环
 * - 其它错误：展示提示，由用户手动重试
 */
import { useEffect } from "react";
import { logger } from "@/lib/logger";
import { reloadOnceForChunkError } from "@/lib/chunk-error";
import { getErrorDetails } from "@/lib/error-details";

interface ErrorProps {
  error: unknown;
  retry: () => void;
}

export default function Error({ error, retry }: ErrorProps) {
  const details = getErrorDetails(error);

  useEffect(() => {
    logger.error("Application error", {
      error,
      digest: details.digest,
      component: "ErrorPage",
    });
    reloadOnceForChunkError(error);
  }, [error, details.digest]);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4">
      <h1 className="text-xl font-medium text-brand-charcoal">出现了一些问题</h1>
      <p className="text-sm text-brand-charcoal/60">抱歉，页面加载时发生了错误，请稍后再试。</p>
      {details.digest && (
        <p className="font-mono text-xs text-brand-charcoal/50">错误编号：{details.digest}</p>
      )}
      {process.env.NODE_ENV === "development" && details.message && (
        <p className="max-w-md rounded-lg border border-brand-charcoal/10 bg-brand-charcoal/5 px-4 py-3 font-mono text-xs text-brand-charcoal/60">
          {details.message}
        </p>
      )}
      <button
        onClick={() => retry()}
        className="rounded-full bg-brand-charcoal px-6 py-2.5 text-sm text-white hover:opacity-90"
      >
        重试
      </button>
    </div>
  );
}
