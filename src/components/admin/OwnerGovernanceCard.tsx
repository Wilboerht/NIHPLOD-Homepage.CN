import Link from "next/link";
import { AlertTriangle, ChevronDown, ChevronRight, Clock, ShieldCheck, Users } from "lucide-react";
import type { OwnerGovernanceData } from "@/lib/admin-dashboard-governance";
import { APPROVAL_POLICIES, type ApprovalPolicyKey } from "@/lib/admin-approval-policy";
import { PERMISSION_LABELS } from "@/lib/admin-permissions";
import { formatDateTimeSeconds, formatRelativeTime } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { DashboardModalCard } from "./DashboardModalCard";
import { StatStrip } from "./StatStrip";

function CountBox({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "danger" | "warning" | "primary";
}) {
  return (
    <div className="min-w-0">
      <p className="truncate text-xs text-ink-muted">{label}</p>
      <p
        className={
          value > 0 && tone === "danger"
            ? "mt-0.5 text-xl font-semibold tabular-nums text-status-danger-fg"
            : value > 0 && tone === "warning"
              ? "mt-0.5 text-xl font-semibold tabular-nums text-status-warning-strong"
              : value > 0 && tone === "primary"
                ? "mt-0.5 text-xl font-semibold tabular-nums text-brand-primary"
                : "mt-0.5 text-xl font-semibold tabular-nums text-brand-charcoal"
        }
      >
        {value}
      </p>
    </div>
  );
}

function GovernanceSummary({ data }: { data: OwnerGovernanceData }) {
  return (
    <StatStrip
      layout="grid"
      className="gap-y-3"
      items={[
        {
          label: "待我审批",
          value: data.approvals.pending,
          tone: data.approvals.pending > 0 ? "warning" : "default",
        },
        {
          label: "已通过待执行",
          value: data.approvals.approvedAwaiting,
          tone: data.approvals.approvedAwaiting > 0 ? "primary" : "default",
        },
        {
          label: "Owner 操作（24h）",
          value: data.ownerOnly.total,
        },
        {
          label: "非 owner 越权",
          value: data.ownerOnly.nonOwner,
          tone: data.ownerOnly.nonOwner > 0 ? "danger" : "default",
        },
      ]}
    />
  );
}

export function OwnerGovernanceCard({ data }: { data: OwnerGovernanceData | null }) {
  if (!data) return null;

  const pending = data.approvals.latestPending;
  const ownerOnly = data.ownerOnly.events;

  return (
    <DashboardModalCard
      title="Owner 治理"
      icon={<ShieldCheck className="h-4 w-4 text-ink-muted" />}
      summary="审批、owner 级权限与高风险操作概览"
      preview={<GovernanceSummary data={data} />}
      modalSize="xl"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted">审批、owner 级权限与高风险操作概览</p>
        <Link
          href="/admin/approvals"
          className="inline-flex items-center gap-1 text-xs text-brand-primary hover:underline"
        >
          进入审批中心
          <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <CountBox label="待我审批" value={data.approvals.pending} tone="warning" />
        <CountBox label="已通过待执行" value={data.approvals.approvedAwaiting} tone="primary" />
        <CountBox label="Owner 专属操作（24h）" value={data.ownerOnly.total} />
        <CountBox
          label="非 owner 执行 owner 级操作"
          value={data.ownerOnly.nonOwner}
          tone="danger"
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-brand-charcoal">
              <Clock className="h-3.5 w-3.5 text-status-warning-fg" />
              待我审批
            </h3>
            <Link
              href="/admin/approvals?status=PENDING"
              className="text-xs text-brand-primary hover:underline"
            >
              查看全部
            </Link>
          </div>
          {pending.length === 0 ? (
            <p className="rounded-surface bg-status-success-soft px-3 py-3 text-sm text-status-success-strong">
              暂无待审批申请
            </p>
          ) : (
            <ul className="divide-y divide-brand-charcoal/5">
              {pending.map((item) => (
                <li key={item.id}>
                  <Link
                    href="/admin/approvals?status=PENDING"
                    className="group flex items-start gap-2 py-2.5"
                  >
                    <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-status-warning-fg" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-brand-charcoal">
                          {APPROVAL_POLICIES[item.policyKey as ApprovalPolicyKey]?.label ??
                            item.policyKey}
                        </span>
                        <Badge variant="warning">待审批</Badge>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-ink-muted">
                        {item.requesterName || item.requesterEmail || item.requesterId} · 目标{" "}
                        {item.targetLabel || item.targetId || "-"} ·
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </span>
                    <ChevronRight className="mt-1 h-3.5 w-3.5 text-ink-faint" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-brand-charcoal">
              <Users className="h-3.5 w-3.5 text-brand-primary" />
              Owner 级权限持有人
            </h3>
            <span className="text-xs text-ink-muted">{data.holders.length} 人</span>
          </div>
          {data.holders.length === 0 ? (
            <p className="rounded-surface bg-status-success-soft px-3 py-3 text-sm text-status-success-strong">
              没有非 owner 持有 owner 级权限
            </p>
          ) : (
            <ul className="max-h-64 divide-y divide-line-subtle overflow-y-auto pr-1">
              {data.holders.map((holder) => (
                <li key={holder.id} className="py-2 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-brand-charcoal">
                      {holder.name || holder.email}
                    </span>
                    <Badge variant="secondary">{holder.roleLabel}</Badge>
                    <Badge variant={holder.totpEnabled ? "success" : "danger"}>
                      TOTP {holder.totpEnabled ? "已启用" : "未启用"}
                    </Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-ink-muted">
                    {holder.permissions
                      .map((permission) => PERMISSION_LABELS[permission] ?? permission)
                      .join("、")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="mt-4 border-t border-line pt-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-medium text-brand-charcoal">Owner 专属操作（近 24 小时）</h3>
          <Link
            href="/admin/audit-logs?actorType=ADMIN"
            className="text-xs text-brand-primary hover:underline"
          >
            查看审计
          </Link>
        </div>
        {ownerOnly.length === 0 ? (
          <p className="text-sm text-ink-muted">暂无 owner 专属操作</p>
        ) : (
          <ul className="max-h-56 divide-y divide-brand-charcoal/5 overflow-y-auto pr-1">
            {ownerOnly.map((event) => (
              <li key={event.id}>
                <Link
                  href={event.href}
                  className="flex items-center gap-2 py-2 text-xs text-brand-charcoal/75 hover:text-brand-charcoal"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {event.label} · {event.actor}
                    {event.target ? ` · ${event.target}` : ""}
                  </span>
                  {event.actorRole && event.actorRole !== "owner" && (
                    <Badge variant="danger">非 owner</Badge>
                  )}
                  <time
                    dateTime={event.createdAt}
                    title={formatDateTimeSeconds(event.createdAt)}
                    className="shrink-0 text-ink-muted"
                  >
                    {formatRelativeTime(event.createdAt)}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <details className="group mt-4 border-t border-line pt-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-brand-charcoal [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            保护规则
          </span>
          <ChevronDown
            aria-hidden="true"
            className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
          />
        </summary>
        <ul className="mt-1.5 space-y-1 text-xs text-ink-muted">
          {data.protectionRules.map((rule) => (
            <li key={rule}>· {rule}</li>
          ))}
        </ul>
        {data.unenforcedActions.length > 0 && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-status-warning-strong">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            仍待补 step-up：{data.unenforcedActions.join("、")}
          </p>
        )}
      </details>
    </DashboardModalCard>
  );
}
