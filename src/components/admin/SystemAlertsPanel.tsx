import Link from "next/link";
import { AlertTriangle, ChevronRight } from "lucide-react";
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

  return (
    <PanelCard
      title={
        <span className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-status-warning-fg" />
          系统告警
        </span>
      }
      action={<span className="text-xs text-ink-muted">共 {total} 项</span>}
      padding="sm"
      className={className}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        {alerts.map((alert) => (
          <Link
            key={alert.key}
            href={alert.href}
            className="group flex items-center gap-3 rounded-lg border border-line bg-surface-subtle px-3 py-2.5 transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40"
          >
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{alert.label}</span>
            <span className="shrink-0 rounded-full bg-status-warning-soft px-2 py-0.5 text-2xs font-medium tabular-nums text-status-warning-fg">
              {alert.count}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
          </Link>
        ))}
      </div>
    </PanelCard>
  );
}
