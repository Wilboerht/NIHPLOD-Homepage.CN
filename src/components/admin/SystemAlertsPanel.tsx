import Link from "next/link";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SystemAlert } from "./SystemAlertIndicator";
import { PanelCard } from "./PanelCard";

interface SystemAlertsPanelProps {
  alerts: SystemAlert[];
  className?: string;
}

/**
 * 仪表盘系统告警面板：把定时任务、通知投递、注销执行等异常从页头图标提升到首屏。
 */
export function SystemAlertsPanel({ alerts, className }: SystemAlertsPanelProps) {
  if (alerts.length === 0) return null;

  const total = alerts.reduce((sum, alert) => sum + alert.count, 0);
  const columnsCls = alerts.length === 1 ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2";
  const lastWide = alerts.length > 1 && alerts.length % 2 === 1;

  return (
    <PanelCard
      title={
        <span className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-status-warning-fg" />
          系统告警
        </span>
      }
      action={<span className="text-xs text-ink-muted">共 {total} 项</span>}
      padding="none"
      headerClassName="mb-0 border-b border-line px-4 pb-3 pt-4 sm:px-5 sm:pt-5"
      className={className}
    >
      <div className={cn("grid gap-px bg-line", columnsCls)}>
        {alerts.map((alert, index) => (
          <Link
            key={alert.key}
            href={alert.href}
            className={cn(
              "group flex min-h-[60px] items-center gap-3 bg-white px-4 py-3 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-primary/40 sm:px-5",
              lastWide && index === alerts.length - 1 && "sm:col-span-2"
            )}
          >
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{alert.label}</span>
            <span className="shrink-0 rounded-full bg-status-warning-soft px-2 py-0.5 text-xs font-medium tabular-nums text-status-warning-fg">
              {alert.count}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
          </Link>
        ))}
      </div>
    </PanelCard>
  );
}
