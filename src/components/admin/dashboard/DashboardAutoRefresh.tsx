"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

interface DashboardAutoRefreshProps {
  /** 服务端统计生成时间（ISO） */
  generatedAt?: string;
  /** 过期阈值，默认 60 秒 */
  staleAfterMs?: number;
}

/**
 * 仪表盘轻量刷新：页面重新可见/获得焦点时，如果统计已过期则刷新一次。
 * 不做固定轮询，避免后台标签页持续打数据库；弹窗打开时跳过。
 */
export function DashboardAutoRefresh({
  generatedAt,
  staleAfterMs = 60_000,
}: DashboardAutoRefreshProps) {
  const router = useRouter();
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    if (!generatedAt) return;
    const generated = new Date(generatedAt).getTime();
    if (!Number.isFinite(generated)) return;

    const maybeRefresh = () => {
      if (document.visibilityState !== "visible") return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      if (Date.now() - generated < staleAfterMs) return;
      if (Date.now() - lastRefreshRef.current < staleAfterMs) return;
      lastRefreshRef.current = Date.now();
      router.refresh();
    };

    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", maybeRefresh);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", maybeRefresh);
    };
  }, [generatedAt, router, staleAfterMs]);

  return null;
}
