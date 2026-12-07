"use client";

import { ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { PanelCard } from "@/components/admin/PanelCard";
import { cn } from "@/lib/utils";
import type { AdvisorAIHealth } from "@/types/advisor-dashboard";

export type AdvisorHealthBadgeVariant = "success" | "warning" | "danger" | "secondary";

type AdvisorHealthSeverity = "unknown" | "healthy" | "warning" | "critical";

function advisorHealthSeverity(health: AdvisorAIHealth | null | undefined): AdvisorHealthSeverity {
  if (!health) return "unknown";
  const warningPercent = health.thresholds?.budgetWarningPercent ?? 80;
  const activeCircuits = health.circuits.filter(
    (item) => item.failureCount > 0 || item.state !== "closed"
  );
  if (
    health.status === "critical" ||
    health.exhausted ||
    health.dailyUsagePercent >= 100 ||
    health.monthlyUsagePercent >= 100
  ) {
    return "critical";
  }
  if (
    health.status === "warning" ||
    health.dailyUsagePercent >= warningPercent ||
    health.monthlyUsagePercent >= warningPercent ||
    activeCircuits.length > 0
  ) {
    return "warning";
  }
  return "healthy";
}

export function isAdvisorHealthHealthy(health: AdvisorAIHealth | null | undefined): boolean {
  return advisorHealthSeverity(health) === "healthy";
}

export function advisorHealthBadge(health: AdvisorAIHealth | null | undefined): {
  label: string;
  variant: AdvisorHealthBadgeVariant;
} {
  switch (advisorHealthSeverity(health)) {
    case "healthy":
      return { label: "正常", variant: "success" };
    case "warning":
      return { label: "注意", variant: "warning" };
    case "critical":
      return { label: "异常", variant: "danger" };
    default:
      return { label: "未知", variant: "secondary" };
  }
}

function formatBudgetPercent(percent: number): string {
  return `${Math.round(percent * 10) / 10}%`;
}

function BudgetBar({
  label,
  usage,
  budget,
  percent,
  warningPercent,
}: {
  label: string;
  usage: number;
  budget: number;
  percent: number;
  warningPercent: number;
}) {
  const configured = budget > 0;
  const width = configured ? Math.min(Math.max(percent, 0), 100) : 0;
  const percentLabel = `${Math.round(percent * 10) / 10}%`;
  const color =
    percent >= 100
      ? "bg-status-danger-fg"
      : percent >= warningPercent
        ? "bg-status-warning-fg"
        : "bg-status-success-fg";

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs">
        <span className="text-ink-muted">{label}</span>
        <span className="min-w-0 text-right font-mono tabular-nums text-ink/80">
          ¥{usage.toFixed(2)}
          {configured ? ` / ¥${budget.toFixed(2)} · ${percentLabel}` : " · 未配置"}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-hover">
        <div className={cn("h-full rounded-full", color)} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function HealthDetails({ health }: { health: AdvisorAIHealth }) {
  const warningPercent = health.thresholds?.budgetWarningPercent ?? 80;
  const activeCircuits = health.circuits.filter(
    (item) => item.failureCount > 0 || item.state !== "closed"
  );

  return (
    <div className="space-y-3">
      <BudgetBar
        label="今日预算"
        usage={health.usage.dailyCost}
        budget={health.budget.dailyCost}
        percent={health.dailyUsagePercent}
        warningPercent={warningPercent}
      />
      <BudgetBar
        label="本月预算"
        usage={health.usage.monthlyCost}
        budget={health.budget.monthlyCost}
        percent={health.monthlyUsagePercent}
        warningPercent={warningPercent}
      />
      {health.queues && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-ink-muted">队列积压</span>
          <span className="text-right tabular-nums text-ink-secondary">
            文 {health.queues.general.queueLength} · 视 {health.queues.vision.queueLength} · 析{" "}
            {health.queues.analysis.queueLength}
          </span>
        </div>
      )}
      {health.cacheMode && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-ink-muted">共享缓存</span>
          <span className="text-ink-secondary">
            {health.cacheMode === "redis" ? "Redis" : "进程内存"}
          </span>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-ink-muted">熔断器</span>
        {activeCircuits.length === 0 ? (
          <span className="text-status-success-strong">全部正常</span>
        ) : (
          <span className="text-status-warning-strong">{activeCircuits.length} 个异常</span>
        )}
      </div>
      {activeCircuits.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {activeCircuits.map((circuit) => {
            const blocked = circuit.isBlocked || circuit.state === "open";
            return (
              <Badge key={circuit.service} variant={blocked ? "danger" : "warning"}>
                {circuit.service}
                {blocked
                  ? " 已熔断"
                  : circuit.failureCount > 0
                    ? ` 失败 ${circuit.failureCount} 次`
                    : " 半开"}
              </Badge>
            );
          })}
        </div>
      )}
      {health.exhausted && (
        <p className="text-xs text-status-danger-fg">
          预算已耗尽{health.exhaustedReason ? `：${health.exhaustedReason}` : ""}
        </p>
      )}
    </div>
  );
}

/**
 * AI 健康卡：正常时折叠为一行摘要（预算比例 + 熔断状态），
 * 异常/预算耗尽/熔断时自动展开完整预算与熔断明细。
 */
export function AdvisorHealthCard({ health }: { health: AdvisorAIHealth | null }) {
  const badge = advisorHealthBadge(health);
  const healthy = isAdvisorHealthHealthy(health);
  const dailyConfigured = Boolean(health && health.budget.dailyCost > 0);
  const monthlyConfigured = Boolean(health && health.budget.monthlyCost > 0);
  const budgetSummary = health
    ? [
        dailyConfigured ? `今日预算 ${formatBudgetPercent(health.dailyUsagePercent)}` : null,
        monthlyConfigured ? `本月 ${formatBudgetPercent(health.monthlyUsagePercent)}` : null,
      ]
        .filter(Boolean)
        .join(" · ") || "预算未配置"
    : "";

  return (
    <PanelCard
      className="h-full"
      title="AI 健康"
      action={
        <Badge variant={badge.variant} size="sm">
          {badge.label}
        </Badge>
      }
    >
      {!health ? (
        <p className="text-xs text-ink-muted">AI 健康数据暂不可用。</p>
      ) : healthy ? (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-control py-1 text-xs text-ink-secondary outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 tabular-nums">{budgetSummary} · 熔断器全部正常</span>
            <ChevronDown
              className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <div className="mt-3">
            <HealthDetails health={health} />
          </div>
        </details>
      ) : (
        <HealthDetails health={health} />
      )}
    </PanelCard>
  );
}
