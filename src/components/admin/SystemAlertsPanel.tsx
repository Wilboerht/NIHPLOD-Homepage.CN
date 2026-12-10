import Link from "next/link";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import { hasDangerAlert, type SystemAlert } from "@/lib/system-alerts";
import { PanelCard } from "./PanelCard";

interface SystemAlertsPanelProps {
  alerts: SystemAlert[];
  className?: string;
}

/**
 * 仪表盘系统告警面板：把定时任务、通知投递、注销执行等异常从页头图标提升到首屏。
 * 与页头共用 `@/lib/system-alerts` 的同一告警模型与严重级。
 */
export function SystemAlertsPanel({ alerts, className }: SystemAlertsPanelProps) {
  if (alerts.length === 0) return null;

  const total = alerts.reduce((sum, alert) => sum + alert.count, 0);
  const danger = hasDangerAlert(alerts);
  const columnsCls = alerts.length === 1 ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2";
  const lastWide = alerts.length > 1 && alerts.length % 2 === 1;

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
      action={<span className="text-xs text-ink-muted">共 {total} 项</span>}
      padding="none"
      headerClassName="mb-0 border-b border-line px-4 py-3 sm:px-5"
      className={className}
    >
      <div className={cn("grid gap-px bg-line", columnsCls)}>
        {alerts.map((alert, index) => {
          const itemDanger = alert.severity === "danger";
          return (
            <Link
              key={alert.key}
              href={alert.href}
              className={cn(
                "group flex items-center gap-3 bg-surface px-4 py-2.5 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40 sm:px-5",
                lastWide && index === alerts.length - 1 && "sm:col-span-2"
              )}
            >
              <span className="min-w-0 flex-1 truncate text-sm text-ink">{alert.label}</span>
              <Badge variant={itemDanger ? "danger" : "warning"} className="shrink-0 tabular-nums">
                {alert.count}
              </Badge>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
            </Link>
          );
        })}
      </div>
    </PanelCard>
  );
}
