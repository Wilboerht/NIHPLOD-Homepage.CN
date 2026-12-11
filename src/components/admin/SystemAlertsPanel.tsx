"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ChevronRight, EyeOff } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import { apiPost } from "@/lib/api-client";
import { hasDangerAlert, type SystemAlert } from "@/lib/system-alerts";
import { PanelCard } from "./PanelCard";

interface SystemAlertsPanelProps {
  alerts: SystemAlert[];
  className?: string;
}

/**
 * 仪表盘系统告警面板：把定时任务、通知投递、注销执行等异常从页头图标提升到首屏。
 * 与页头共用 `@/lib/system-alerts` 的同一告警模型与严重级。
 * 支持按当前管理员忽略单个/全部告警；计数继续增长或告警恢复后重新触发时会再次出现。
 */
export function SystemAlertsPanel({ alerts, className }: SystemAlertsPanelProps) {
  const router = useRouter();
  // 本地忽略快照：与后端语义一致（计数超过快照时重新显示），
  // 同时避免在 effect 中同步 setState；router.refresh() 后以服务端过滤为准。
  const [dismissedCounts, setDismissedCounts] = useState<Record<string, number>>({});
  const [dismissing, setDismissing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const items = alerts.filter((alert) => {
    const dismissedCount = dismissedCounts[alert.key];
    return dismissedCount === undefined || alert.count > dismissedCount;
  });

  const dismiss = async (alert: SystemAlert | null) => {
    if (dismissing) return;
    setDismissing(true);
    setActionError(null);
    try {
      await apiPost(
        "/api/admin/system-alerts/dismiss",
        alert ? { alertKey: alert.key } : { all: true }
      );
      setDismissedCounts((prev) => ({
        ...prev,
        ...Object.fromEntries((alert ? [alert] : alerts).map((item) => [item.key, item.count])),
      }));
      // 同步页头/侧边栏告警计数（AdminShell 监听该事件立即重拉 nav-counts）
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      router.refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "忽略告警失败");
    } finally {
      setDismissing(false);
    }
  };

  if (items.length === 0) return null;

  const total = items.reduce((sum, alert) => sum + alert.count, 0);
  const danger = hasDangerAlert(items);
  const columnsCls = items.length === 1 ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2";
  const lastWide = items.length > 1 && items.length % 2 === 1;

  return (
    <PanelCard
      title={
        <span className="flex items-center gap-2">
          <AlertTriangle
            className={cn("h-4 w-4", danger ? "text-status-danger-fg" : "text-status-warning-fg")}
          />
          系统告警
        </span>
      }
      action={
        <span className="flex items-center gap-3">
          <span className="text-xs text-ink-muted">共 {total} 项</span>
          <button
            type="button"
            onClick={() => void dismiss(null)}
            disabled={dismissing}
            className="text-xs text-ink-muted transition-colors hover:text-ink hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            {dismissing ? "处理中…" : "全部忽略"}
          </button>
        </span>
      }
      padding="none"
      headerClassName="mb-0 border-b border-line px-4 py-3 sm:px-5"
      className={className}
    >
      <div className={cn("grid gap-px bg-line", columnsCls)}>
        {items.map((alert, index) => {
          const itemDanger = alert.severity === "danger";
          return (
            <div
              key={alert.key}
              className={cn(
                "group flex items-center bg-surface transition-colors hover:bg-surface-subtle",
                lastWide && index === items.length - 1 && "sm:col-span-2"
              )}
            >
              <Link
                href={alert.href}
                className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40 sm:px-5"
              >
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{alert.label}</span>
                <Badge
                  variant={itemDanger ? "danger" : "warning"}
                  className="shrink-0 tabular-nums"
                >
                  {alert.count}
                </Badge>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
              </Link>
              <button
                type="button"
                onClick={() => void dismiss(alert)}
                disabled={dismissing}
                className="mr-2 shrink-0 rounded-control p-1.5 text-ink-faint transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                aria-label={`忽略告警：${alert.label}`}
                title="忽略该告警（计数继续增长时会重新提醒）"
              >
                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      {actionError && (
        <p className="border-t border-line px-4 py-2 text-xs text-status-danger-fg sm:px-5">
          {actionError}
        </p>
      )}
    </PanelCard>
  );
}
