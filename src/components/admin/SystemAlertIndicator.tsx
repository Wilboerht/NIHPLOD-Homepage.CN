"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import { hasDangerAlert, type SystemAlert } from "@/lib/system-alerts";

export type { SystemAlert } from "@/lib/system-alerts";

interface SystemAlertIndicatorProps {
  alerts: SystemAlert[];
  /** 侧边栏等场景显示文字标签；仪表盘页头保持纯图标 */
  showLabel?: boolean;
  /** 弹层对齐方向；顶部栏右侧使用 end，避免溢出视口 */
  align?: "start" | "end";
  /** 仅对具备 audit:read 的管理员展示告警历史入口 */
  showHistoryLink?: boolean;
  /** 告警计数快照时间（来自 nav-counts generatedAt） */
  updatedAt?: string;
}

const UTC8_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function utc8DayKey(date: Date): string {
  return UTC8_DAY_FORMATTER.format(date);
}

/** 顶部栏展示 HH:mm；跨天补充日期，避免误读 */
function formatUpdatedAt(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const sameDay = utc8DayKey(date) === utc8DayKey(new Date());
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    ...(sameDay ? {} : { month: "2-digit", day: "2-digit" }),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * 系统告警入口。
 * 平时只显示感叹号图标 + 数量徽标；showLabel 时显示文字。点击后展开具体告警。
 * 侧边栏在页面底部向上展开，页头向下展开；支持 Esc/外部点击/路由切换关闭。
 */
export function SystemAlertIndicator({
  alerts,
  showLabel = false,
  align = "start",
  showHistoryLink = false,
  updatedAt,
}: SystemAlertIndicatorProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();

  const close = () => detailsRef.current?.removeAttribute("open");

  useEffect(() => {
    const details = detailsRef.current;
    if (!details) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!details.open) return;
      if (!details.contains(event.target as Node)) {
        details.removeAttribute("open");
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && details.open) {
        details.removeAttribute("open");
        details.scrollIntoView({ block: "nearest" });
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // 跨页导航后 AdminShell 不会卸载，主动收起弹层避免悬浮在新页面上
  useEffect(() => {
    detailsRef.current?.removeAttribute("open");
  }, [pathname]);

  if (alerts.length === 0) return null;

  const total = alerts.reduce((sum, alert) => sum + alert.count, 0);
  const danger = hasDangerAlert(alerts);
  const updatedLabel = formatUpdatedAt(updatedAt);

  return (
    <details ref={detailsRef} className={cn("group relative block", showLabel && "w-full")}>
      <summary
        className={cn(
          "relative flex cursor-pointer list-none items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden",
          danger
            ? "text-status-danger-fg hover:bg-status-danger-soft focus-visible:ring-status-danger-fg/30 group-open:text-status-danger-fg"
            : "text-status-warning-fg hover:bg-status-warning-soft focus-visible:ring-brand-primary/40 group-open:text-status-warning-fg",
          showLabel
            ? "min-h-11 rounded-control px-2.5 py-2 text-sm lg:h-8 lg:min-h-0 lg:py-0"
            : "h-11 w-11 justify-center rounded-control sm:h-8 sm:w-8"
        )}
        aria-label={`系统告警，共 ${total} 项`}
        title={`系统告警，共 ${total} 项`}
      >
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {showLabel ? (
          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
            <span className="truncate">系统告警</span>
            <Badge variant={danger ? "danger" : "warning"} className="shrink-0 tabular-nums">
              {total}
            </Badge>
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs font-semibold leading-none text-white",
              danger ? "bg-status-danger-fg" : "bg-status-warning-fg"
            )}
          >
            {total > 99 ? "99+" : total}
          </span>
        )}
      </summary>

      <div
        className={cn(
          "absolute z-dropdown max-h-[min(70vh,24rem)] w-64 overflow-y-auto overscroll-contain rounded-surface border bg-surface p-1.5 shadow-popover",
          danger ? "border-status-danger-line" : "border-status-warning-line",
          align === "end" ? "right-0" : "left-0",
          showLabel ? "bottom-full mb-2" : "top-full mt-2"
        )}
      >
        <div className="flex items-center justify-between px-2.5 py-1.5">
          <span
            className={cn(
              "text-xs font-medium",
              danger ? "text-status-danger-fg" : "text-status-warning-fg"
            )}
          >
            系统告警
          </span>
          <span className="text-xs tabular-nums text-ink-muted">共 {total} 项</span>
        </div>
        <div className="flex flex-col gap-1">
          {alerts.map((alert) => {
            const itemDanger = alert.severity === "danger";
            return (
              <Link
                key={alert.key}
                href={alert.href}
                onClick={close}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-control px-2.5 py-2 text-xs text-ink/80 transition-colors",
                  itemDanger ? "hover:bg-status-danger-soft" : "hover:bg-status-warning-soft"
                )}
              >
                <span className="min-w-0 truncate">{alert.label}</span>
                <span
                  className={cn(
                    "flex shrink-0 items-center gap-1 font-semibold tabular-nums",
                    itemDanger ? "text-status-danger-fg" : "text-status-warning-fg"
                  )}
                >
                  {alert.count}
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </Link>
            );
          })}
        </div>
        {(showHistoryLink || updatedLabel) && (
          <div className="mt-1 border-t border-line px-2.5 pb-1 pt-2">
            {showHistoryLink && (
              <div className="flex items-center justify-between gap-2">
                <Link
                  href="/admin/alerts"
                  onClick={close}
                  className="text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                >
                  告警事件
                </Link>
                <Link
                  href="/admin/alerts?view=notifications"
                  onClick={close}
                  className="text-xs text-ink-muted hover:text-ink hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                >
                  通知流水
                </Link>
              </div>
            )}
            {updatedLabel && (
              <p
                className={cn(
                  "text-xs tabular-nums text-ink-faint",
                  showHistoryLink ? "mt-1" : "text-right"
                )}
              >
                更新于 {updatedLabel}
              </p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
