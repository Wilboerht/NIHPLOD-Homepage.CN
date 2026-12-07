"use client";

import { useEffect, useState } from "react";
import { formatMonthDayTime, formatRelativeTime } from "@/lib/format";
import { Switch } from "@/components/ui/Switch";

interface AdvisorAutoRefreshProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  nextRefreshAt: number | null;
  pageVisible: boolean;
  refreshing: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

/** 概览自动刷新控制：开关 + 与页面轮询一致的倒计时 + 最近成功/失败时间。 */
export function AdvisorAutoRefresh({
  enabled,
  onToggle,
  nextRefreshAt,
  pageVisible,
  refreshing,
  lastSuccessAt,
  lastFailureAt,
}: AdvisorAutoRefreshProps) {
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!enabled || !pageVisible) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled, pageVisible]);

  const remaining =
    enabled && pageVisible && nextRefreshAt && now > 0
      ? Math.ceil((nextRefreshAt - now) / 1000)
      : null;

  const countdownText = !enabled
    ? "已暂停"
    : !pageVisible
      ? "页面不可见，已暂停"
      : refreshing
        ? "刷新中…"
        : remaining === null
          ? "准备刷新"
          : remaining <= 0
            ? "即将刷新…"
            : `${remaining}s 后刷新`;

  const lastTimes =
    now > 0
      ? [
          lastSuccessAt ? `成功 ${formatRelativeTime(lastSuccessAt)}` : null,
          lastFailureAt ? `失败 ${formatRelativeTime(lastFailureAt)}` : null,
        ].filter(Boolean)
      : [];

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <span className="text-xs text-ink-muted">自动刷新</span>
        <Switch checked={enabled} onChange={onToggle} ariaLabel="自动刷新" />
      </div>
      <span className="text-xs text-ink-faint">{countdownText}</span>
      {lastTimes.length > 0 && (
        <span
          className="text-right text-xs text-ink-faint"
          title={[lastSuccessAt, lastFailureAt]
            .filter((value): value is string => Boolean(value))
            .map((value) => formatMonthDayTime(value))
            .join(" / ")}
        >
          {lastTimes.join(" · ")}
        </span>
      )}
    </div>
  );
}
