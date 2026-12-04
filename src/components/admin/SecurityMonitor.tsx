import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle, ChevronRight, ShieldCheck, Wallet } from "lucide-react";
import type {
  MonitorEventView,
  SecurityMonitorData,
  SecurityMonitorGroup,
} from "@/lib/admin-dashboard-governance";
import { formatDateTimeSeconds, formatRelativeTime } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { DashboardModalCard } from "./DashboardModalCard";
import { StatStrip } from "./StatStrip";

function riskBadge(risk: string | null) {
  if (risk === "CRITICAL") return <Badge variant="danger">严重</Badge>;
  if (risk === "HIGH") return <Badge variant="danger">高</Badge>;
  return null;
}

function outcomeBadge(event: MonitorEventView) {
  if (event.outcome === "FAILURE") return <Badge variant="danger">失败</Badge>;
  if (event.outcome === "PENDING") return <Badge variant="warning">进行中</Badge>;
  if (event.outcome === "PARTIAL") return <Badge variant="warning">部分成功</Badge>;
  return null;
}

function EventList({ events, emptyText }: { events: MonitorEventView[]; emptyText: string }) {
  if (events.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-surface bg-status-success-soft px-3 py-3 text-sm text-status-success-strong">
        <ShieldCheck className="h-4 w-4 shrink-0" />
        {emptyText}
      </div>
    );
  }

  return (
    <ul className="-mx-1 divide-y divide-brand-charcoal/5">
      {events.map((event) => (
        <li key={event.id}>
          <Link
            href={event.href}
            className="group -mx-1 flex items-start gap-2.5 rounded-lg px-1 py-2.5 transition-colors hover:bg-surface-muted"
          >
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-muted text-ink-muted">
              {event.kind === "auth" ? (
                <AlertTriangle className="h-3.5 w-3.5 text-status-warning-fg" />
              ) : event.kind === "funds" || event.kind === "spent" ? (
                <Wallet className="h-3.5 w-3.5" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-sm font-medium text-brand-charcoal">
                  {event.label}
                </span>
                {riskBadge(event.riskLevel)}
                {outcomeBadge(event)}
                {event.amount && (
                  <span className="ml-auto shrink-0 text-xs font-semibold tabular-nums text-brand-charcoal">
                    {event.amount}
                  </span>
                )}
              </span>
              <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-muted">
                <span className="truncate">{event.actor}</span>
                {event.actorRole && <span className="shrink-0">· {event.actorRole}</span>}
                {event.target && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">目标 {event.target}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <time dateTime={event.createdAt} title={formatDateTimeSeconds(event.createdAt)}>
                  {formatRelativeTime(event.createdAt)}
                </time>
              </span>
            </span>
            <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function StatRow({
  items,
}: {
  items: { label: string; value: number; tone?: "danger" | "warning" }[];
}) {
  return (
    <dl className="mb-3 grid grid-cols-3 gap-4 border-y border-line py-2.5">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="truncate text-xs text-ink-muted">{item.label}</dt>
          <dd
            className={
              item.value > 0 && item.tone === "danger"
                ? "mt-0.5 text-lg font-semibold tabular-nums text-status-danger-fg"
                : item.value > 0 && item.tone === "warning"
                  ? "mt-0.5 text-lg font-semibold tabular-nums text-status-warning-strong"
                  : "mt-0.5 text-lg font-semibold tabular-nums text-brand-charcoal"
            }
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SecuritySummary({ data }: { data: SecurityMonitorData }) {
  return (
    <StatStrip
      layout="grid"
      className="gap-y-3"
      items={[
        { label: "敏感操作", value: data.sensitive.total },
        {
          label: "高危/严重",
          value: data.sensitive.highRisk,
          tone: data.sensitive.highRisk > 0 ? "danger" : "default",
        },
        {
          label: "认证失败",
          value: data.sensitive.authFailures,
          tone: data.sensitive.authFailures > 0 ? "warning" : "default",
        },
        {
          label: "资金失败",
          value: data.funds.failures,
          tone: data.funds.failures > 0 ? "danger" : "default",
        },
      ]}
    />
  );
}

function MonitorCard({
  title,
  icon,
  group,
  stats,
  emptyText,
  viewAllHref,
  viewAllLabel,
}: {
  title: string;
  icon: ReactNode;
  group: SecurityMonitorGroup;
  stats: { label: string; value: number; tone?: "danger" | "warning" }[];
  emptyText: string;
  viewAllHref: string;
  viewAllLabel: string;
}) {
  return (
    <section className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-medium text-brand-charcoal">
          {icon}
          {title}
        </h3>
        <Link href={viewAllHref} className="text-xs text-brand-primary hover:underline">
          {viewAllLabel}
        </Link>
      </div>
      <StatRow items={stats} />
      <div className="mb-2 flex items-center justify-between text-xs text-ink-muted">
        <span>近 24 小时</span>
        <span>{group.total} 条</span>
      </div>
      <EventList events={group.events} emptyText={emptyText} />
    </section>
  );
}

export function SecurityMonitor({
  data,
  error = false,
}: {
  data: SecurityMonitorData | null;
  error?: boolean;
}) {
  if (error) {
    return (
      <DashboardModalCard
        title="安全与资金监控"
        icon={<ShieldCheck className="h-4 w-4 text-ink-muted" />}
        summary="监控数据加载失败"
        preview={
          <div className="flex items-start gap-2 rounded-surface bg-status-warning-soft px-3 py-2.5 text-sm text-status-warning-strong">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            请刷新页面，或前往审计日志查看。
          </div>
        }
        modalSize="lg"
      >
        <div className="flex items-start gap-2 rounded-xl bg-status-warning-soft px-3 py-3 text-sm text-status-warning-strong">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p>监控数据加载失败</p>
            <p className="mt-1 text-xs text-status-warning-strong/80">请刷新页面，或前往审计日志查看。</p>
          </div>
        </div>
      </DashboardModalCard>
    );
  }
  if (!data) return null;

  return (
    <DashboardModalCard
      title="安全与资金监控"
      icon={<ShieldCheck className="h-4 w-4 text-ink-muted" />}
      summary="近 24 小时敏感操作与资金异常概览"
      preview={<SecuritySummary data={data} />}
      modalSize="xl"
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MonitorCard
          title="敏感操作"
          icon={<ShieldCheck className="h-4 w-4 text-ink-muted" />}
          group={data.sensitive}
          stats={[
            { label: "高危/严重", value: data.sensitive.highRisk, tone: "danger" },
            { label: "认证失败", value: data.sensitive.authFailures, tone: "warning" },
            { label: "操作人", value: data.sensitive.actors },
          ]}
          emptyText="近 24 小时无敏感操作"
          viewAllHref="/admin/audit-logs?actorType=ADMIN&category=security"
          viewAllLabel="查看全部安全操作"
        />
        <MonitorCard
          title="资金操作"
          icon={<Wallet className="h-4 w-4 text-ink-muted" />}
          group={data.funds}
          stats={[
            { label: "人工操作", value: data.funds.manual },
            { label: "系统入账", value: data.funds.system },
            { label: "失败", value: data.funds.failures, tone: "danger" },
          ]}
          emptyText="近 24 小时无人工资金操作"
          viewAllHref="/admin/audit-logs?actorType=ALL&category=finance"
          viewAllLabel="查看全部资金操作"
        />
      </div>
    </DashboardModalCard>
  );
}
