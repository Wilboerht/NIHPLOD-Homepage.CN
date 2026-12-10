"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Activity, ArrowRight, CheckCircle2, ChevronRight, History, RefreshCw } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { SYSTEM_ALERT_DEFINITIONS, type SystemAlertSeverity } from "@/lib/system-alerts";
import { AdminHubTabs, DateRangeFilter, ErrorState, ListToolbar } from "@/components/admin";
import { PanelCard } from "@/components/admin/PanelCard";
import { Empty } from "@/components/ui/Empty";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Pagination } from "@/components/ui/Pagination";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useListQuery } from "@/hooks/useListQuery";
import { deferInEffect } from "@/hooks/deferInEffect";

type AlertTransition = "ACTIVATED" | "RESOLVED";

interface AlertEventItem {
  id: string;
  alertKey: string;
  label: string;
  href: string | null;
  severity: SystemAlertSeverity;
  transition: AlertTransition;
  count: number;
  previousCount: number;
  occurredAt: string;
}

interface ActiveAlertState {
  key: string;
  label: string;
  href: string;
  severity: SystemAlertSeverity;
  count: number;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

interface AlertEventPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface AlertEventsResponse {
  items: AlertEventItem[];
  pagination: AlertEventPagination;
  activeStates: ActiveAlertState[];
  generatedAt?: string;
}

const DEFAULT_PAGINATION: AlertEventPagination = {
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 1,
};

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALERT_KEYS = new Set(SYSTEM_ALERT_DEFINITIONS.map((definition) => definition.key));

const ALERT_OPTIONS = [
  { value: "", label: "全部告警" },
  ...SYSTEM_ALERT_DEFINITIONS.map((definition) => ({
    value: definition.key,
    label: definition.label,
  })),
];

const TRANSITION_OPTIONS = [
  { value: "", label: "全部变更" },
  { value: "ACTIVATED", label: "触发" },
  { value: "RESOLVED", label: "恢复" },
];

function formatSeenAt(value: string | null): string {
  return value ? formatDateTime(value) : "待首次同步";
}

function EventsSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <PanelCard key={index} padding="sm">
          <Skeleton className="h-4 w-40 bg-surface-hover" />
          <Skeleton className="mt-2 h-3 w-64 bg-surface-muted" />
        </PanelCard>
      ))}
    </div>
  );
}

/** 系统告警触发/恢复时间线与当前活跃告警。 */
export function AlertEventsView() {
  const { get, getNumber, update } = useListQuery();
  const takeLatest = useLatestRequest();
  const page = Math.min(getNumber("page", 1), 1000);
  const pageSize = Math.min(getNumber("pageSize", 20, 10), 100);
  const rawAlertKey = get("alertKey");
  const alertKey = ALERT_KEYS.has(rawAlertKey) ? rawAlertKey : "";
  const rawTransition = get("transition");
  const transition = TRANSITION_OPTIONS.some((option) => option.value === rawTransition)
    ? (rawTransition as AlertTransition | "")
    : "";
  const rawStartDate = get("startDate");
  const startDate = DATE_PARAM_RE.test(rawStartDate) ? rawStartDate : "";
  const rawEndDate = get("endDate");
  const endDate = DATE_PARAM_RE.test(rawEndDate) ? rawEndDate : "";

  const [items, setItems] = useState<AlertEventItem[]>([]);
  const [activeStates, setActiveStates] = useState<ActiveAlertState[]>([]);
  const [pagination, setPagination] = useState<AlertEventPagination>(DEFAULT_PAGINATION);
  const [generatedAt, setGeneratedAt] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const data = await apiGet<AlertEventsResponse>("/api/admin/alerts/events", {
        page,
        pageSize,
        alertKey: alertKey || undefined,
        transition: transition || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      if (!isLatest()) return;
      setItems(Array.isArray(data?.items) ? data.items : []);
      setActiveStates(Array.isArray(data?.activeStates) ? data.activeStates : []);
      setPagination(data?.pagination ?? { ...DEFAULT_PAGINATION, page, pageSize });
      setGeneratedAt(data?.generatedAt);
    } catch (err) {
      if (!isLatest()) return;
      setItems([]);
      setActiveStates([]);
      setPagination({ ...DEFAULT_PAGINATION, page, pageSize });
      setError(err instanceof ApiError ? err.message : "加载告警事件失败，请稍后重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [alertKey, endDate, page, pageSize, startDate, takeLatest, transition]);

  useEffect(() => {
    deferInEffect(() => load());
  }, [load]);

  useEffect(() => {
    if (loading) return;
    if (pagination.totalPages > 0 && page > pagination.totalPages) {
      update({ page: String(pagination.totalPages) }, { replace: true });
    }
  }, [loading, page, pagination.totalPages, update]);

  const activeFilterCount =
    (alertKey ? 1 : 0) + (transition ? 1 : 0) + (startDate || endDate ? 1 : 0);

  return (
    <div className="flex flex-col gap-4">
      <ListToolbar
        heading={<AdminHubTabs section="audit" />}
        activeCount={activeFilterCount}
        onClear={() => update({ alertKey: null, transition: null, startDate: null, endDate: null })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {generatedAt && (
              <span className="text-xs tabular-nums text-ink-muted">
                更新于 {formatDateTime(generatedAt)}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load()}
              loading={loading}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              刷新
            </Button>
          </div>
        }
      >
        <div className="w-full md:w-44">
          <Select
            aria-label="按告警类型筛选"
            size="sm"
            options={ALERT_OPTIONS}
            value={alertKey}
            onChange={(event) => update({ alertKey: event.target.value })}
          />
        </div>
        <div className="w-full md:w-44">
          <Select
            aria-label="按变更类型筛选"
            size="sm"
            options={TRANSITION_OPTIONS}
            value={transition}
            onChange={(event) => update({ transition: event.target.value })}
          />
        </div>
        <DateRangeFilter
          from={startDate}
          to={endDate}
          onChange={(next) => update({ startDate: next.from || null, endDate: next.to || null })}
        />
      </ListToolbar>

      {loading ? (
        <EventsSkeleton />
      ) : error ? (
        <ErrorState
          title="加载告警事件失败"
          description={error}
          action={
            <Button size="sm" variant="outline" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : (
        <>
          <PanelCard
            title={
              <span className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-status-warning-fg" aria-hidden="true" />
                当前活跃告警
              </span>
            }
            action={<span className="text-xs text-ink-muted">共 {activeStates.length} 项</span>}
            padding="none"
            headerClassName="mb-0 border-b border-line px-4 py-3 sm:px-5"
          >
            {activeStates.length === 0 ? (
              <p className="flex items-center gap-2 px-4 py-4 text-sm text-ink-muted sm:px-5">
                <CheckCircle2
                  className="h-4 w-4 shrink-0 text-status-success-fg"
                  aria-hidden="true"
                />
                当前无活跃告警
              </p>
            ) : (
              <div className="divide-y divide-line">
                {activeStates.map((state) => (
                  <Link
                    key={state.key}
                    href={state.href}
                    className="group flex items-center gap-3 bg-surface px-4 py-3 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40 sm:px-5"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-ink">{state.label}</span>
                      <span className="mt-0.5 block text-xs text-ink-muted">
                        首次发现 {formatSeenAt(state.firstSeenAt)} · 最近检测{" "}
                        {formatSeenAt(state.lastSeenAt)}
                      </span>
                    </span>
                    <Badge
                      variant={state.severity === "danger" ? "danger" : "warning"}
                      className="shrink-0 tabular-nums"
                    >
                      {state.count}
                    </Badge>
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5"
                      aria-hidden="true"
                    />
                  </Link>
                ))}
              </div>
            )}
          </PanelCard>

          <div className="flex flex-col gap-3">
            <h2 className="text-sm font-medium text-ink">状态变更记录</h2>
            {items.length === 0 ? (
              <Empty
                icon={<History className="h-8 w-8 text-ink-muted" />}
                title="暂无告警事件"
                description={
                  activeFilterCount > 0
                    ? "当前筛选条件下没有事件，可清除筛选后查看全部。"
                    : "系统告警触发或恢复后会记录在这里。"
                }
                className="py-12"
              />
            ) : (
              <div className="space-y-3">
                {items.map((event) => {
                  const activated = event.transition === "ACTIVATED";
                  const badgeVariant = activated
                    ? event.severity === "danger"
                      ? "danger"
                      : "warning"
                    : "success";
                  return (
                    <PanelCard key={event.id} padding="sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={badgeVariant} size="sm">
                              {activated ? "触发" : "恢复"}
                            </Badge>
                            <p className="text-sm font-medium text-ink">{event.label}</p>
                          </div>
                          <p className="mt-1 text-xs text-ink-muted">
                            {formatDateTime(event.occurredAt)} ·{" "}
                            {activated
                              ? `当前 ${event.count} 项`
                              : `此前 ${event.previousCount} 项`}
                          </p>
                        </div>
                        {event.href && (
                          <Link
                            href={event.href}
                            className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                          >
                            前往处理
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        )}
                      </div>
                    </PanelCard>
                  );
                })}
              </div>
            )}
          </div>

          {items.length > 0 && (
            <Pagination
              page={pagination.page}
              pageSize={pagination.pageSize}
              total={pagination.total}
              onChange={(next) => update({ page: String(next) })}
              onPageSizeChange={(next) => update({ pageSize: String(next), page: null })}
            />
          )}
        </>
      )}
    </div>
  );
}
