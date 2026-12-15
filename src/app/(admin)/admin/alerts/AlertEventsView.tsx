"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Download,
  History,
  RefreshCw,
} from "lucide-react";
import { apiDelete, apiGet, apiPost, ApiError } from "@/lib/api-client";
import { downloadFromUrl } from "@/lib/client-download";
import { formatDateTime } from "@/lib/format";
import {
  SYSTEM_ALERT_DEFINITIONS,
  isSystemAlertKey,
  type SystemAlertSeverity,
} from "@/lib/system-alerts";
import { AdminHubTabs, DateRangeFilter, ErrorState, ListToolbar } from "@/components/admin";
import { PanelCard } from "@/components/admin/PanelCard";
import { Empty } from "@/components/ui/Empty";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Pagination } from "@/components/ui/Pagination";
import { useToast } from "@/components/ui/Toast";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useListQuery } from "@/hooks/useListQuery";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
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
  /** 当前管理员是否有该告警的查看/忽略权限 */
  canManage?: boolean;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

interface AlertEventPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface AlertDismissal {
  alertKey: string;
  count: number;
  dismissedAt: string;
  scope: "admin" | "global";
}

interface AlertEventsResponse {
  items: AlertEventItem[];
  pagination: AlertEventPagination;
  activeStates: ActiveAlertState[];
  dismissals?: AlertDismissal[];
  canManageGlobal?: boolean;
  generatedAt?: string;
}

const DEFAULT_PAGINATION: AlertEventPagination = {
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 1,
};

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;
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
  const { can } = useAdminPermissions();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { get, getNumber, update } = useListQuery();
  const takeLatest = useLatestRequest();
  const { success, error: showError } = useToast();
  const page = Math.min(getNumber("page", 1), 1000);
  const pageSize = Math.min(getNumber("pageSize", 20, 10), 100);
  const rawAlertKey = get("alertKey");
  const alertKey = isSystemAlertKey(rawAlertKey) ? rawAlertKey : "";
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
  const [dismissals, setDismissals] = useState<AlertDismissal[]>([]);
  const [canManageGlobal, setCanManageGlobal] = useState(false);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [globalActionKey, setGlobalActionKey] = useState<string | null>(null);
  const [globalAllLoading, setGlobalAllLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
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
      setDismissals(Array.isArray(data?.dismissals) ? data.dismissals : []);
      setCanManageGlobal(data?.canManageGlobal === true);
      setPagination(data?.pagination ?? { ...DEFAULT_PAGINATION, page, pageSize });
      setGeneratedAt(data?.generatedAt);
    } catch (err) {
      if (!isLatest()) return;
      setItems([]);
      setActiveStates([]);
      setDismissals([]);
      setCanManageGlobal(false);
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

  const restoreDismissal = async (targetKey: string) => {
    if (restoringKey) return;
    setRestoringKey(targetKey);
    try {
      await apiDelete(`/api/admin/system-alerts/dismiss?alertKey=${encodeURIComponent(targetKey)}`);
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      success("已恢复该告警提醒");
      await load();
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "恢复提醒失败");
    } finally {
      setRestoringKey(null);
    }
  };

  const dismissGlobally = async (targetKey?: string) => {
    if (globalActionKey || globalAllLoading) return;
    if (targetKey) setGlobalActionKey(targetKey);
    else setGlobalAllLoading(true);
    try {
      await apiPost(
        "/api/admin/system-alerts/dismiss",
        targetKey ? { alertKey: targetKey, scope: "global" } : { all: true, scope: "global" }
      );
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      success(targetKey ? "已全员忽略该告警" : "已全员忽略全部系统告警");
      await load();
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "全员忽略失败");
    } finally {
      setGlobalActionKey(null);
      setGlobalAllLoading(false);
    }
  };

  const restoreGlobally = async (targetKey?: string) => {
    if (globalActionKey || globalAllLoading) return;
    if (targetKey) setGlobalActionKey(targetKey);
    else setGlobalAllLoading(true);
    try {
      const query = targetKey
        ? `alertKey=${encodeURIComponent(targetKey)}&scope=global`
        : "all=1&scope=global";
      await apiDelete(`/api/admin/system-alerts/dismiss?${query}`);
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      success(targetKey ? "已恢复该告警的全员提醒" : "已恢复全部告警的全员提醒");
      await load();
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "恢复全员提醒失败");
    } finally {
      setGlobalActionKey(null);
      setGlobalAllLoading(false);
    }
  };

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const query = new URLSearchParams();
      if (alertKey) query.set("alertKey", alertKey);
      if (transition) query.set("transition", transition);
      if (startDate) query.set("startDate", startDate);
      if (endDate) query.set("endDate", endDate);
      const suffix = query.toString();
      const url = `/api/admin/alerts/events/export${suffix ? `?${suffix}` : ""}`;
      const filename = `system-alert-events-${new Date().toISOString().slice(0, 10)}.csv`;
      try {
        await downloadFromUrl(url, filename);
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await downloadFromUrl(url, filename);
      }
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "导出告警历史失败");
    } finally {
      setExporting(false);
    }
  };

  const adminDismissalByKey = new Map(
    dismissals.filter((item) => item.scope === "admin").map((item) => [item.alertKey, item])
  );
  const globalDismissalByKey = new Map(
    dismissals.filter((item) => item.scope === "global").map((item) => [item.alertKey, item])
  );
  const allGloballyDismissed =
    activeStates.length > 0 &&
    activeStates.every((state) => {
      const dismissal = globalDismissalByKey.get(state.key);
      return Boolean(dismissal && state.count <= dismissal.count);
    });

  return (
    <div className="flex flex-col gap-4">
      {totpModal}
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
            {can("audit:export") && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void exportCsv()}
                loading={exporting}
                leftIcon={<Download className="h-4 w-4" />}
              >
                导出 CSV
              </Button>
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
            action={
              <span className="flex items-center gap-3">
                <span className="text-xs text-ink-muted">共 {activeStates.length} 项</span>
                {canManageGlobal && activeStates.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={globalAllLoading}
                    onClick={() =>
                      allGloballyDismissed ? void restoreGlobally() : void dismissGlobally()
                    }
                  >
                    {allGloballyDismissed ? "恢复全员提醒" : "全员忽略"}
                  </Button>
                )}
              </span>
            }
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
                {activeStates.map((state) => {
                  const adminDismissal = adminDismissalByKey.get(state.key);
                  const globalDismissal = globalDismissalByKey.get(state.key);
                  const adminDismissed = Boolean(
                    adminDismissal && state.count <= adminDismissal.count
                  );
                  const globalDismissed = Boolean(
                    globalDismissal && state.count <= globalDismissal.count
                  );
                  const effectiveDismissal = globalDismissed
                    ? globalDismissal
                    : adminDismissed
                      ? adminDismissal
                      : undefined;
                  const dismissed = Boolean(effectiveDismissal);
                  const canManage = state.canManage !== false;
                  const rowBody = (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-ink">{state.label}</span>
                          {dismissed && (
                            <Badge variant="secondary" size="sm">
                              {globalDismissed ? "已全员忽略" : "已忽略"}
                            </Badge>
                          )}
                        </span>
                        <span className="mt-0.5 block text-xs text-ink-muted">
                          首次发现 {formatSeenAt(state.firstSeenAt)} · 最近检测{" "}
                          {formatSeenAt(state.lastSeenAt)}
                        </span>
                        {dismissed && effectiveDismissal && (
                          <span className="mt-0.5 block text-xs text-ink-faint">
                            已于 {formatDateTime(effectiveDismissal.dismissedAt)} 忽略
                            {globalDismissed ? "（全部管理员）" : ""}
                          </span>
                        )}
                      </span>
                      <Badge
                        variant={state.severity === "danger" ? "danger" : "warning"}
                        className="shrink-0 tabular-nums"
                      >
                        {state.count}
                      </Badge>
                      {canManage && (
                        <ChevronRight
                          className="h-3.5 w-3.5 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5"
                          aria-hidden="true"
                        />
                      )}
                    </>
                  );
                  return (
                    <div key={state.key} className="flex items-center bg-surface">
                      {canManage ? (
                        <Link
                          href={state.href}
                          className="group flex min-w-0 flex-1 items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40 sm:px-5"
                        >
                          {rowBody}
                        </Link>
                      ) : (
                        <div
                          className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 sm:px-5"
                          title="无该告警所属模块的处理权限"
                        >
                          {rowBody}
                        </div>
                      )}
                      {globalDismissed && canManageGlobal ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mr-3 shrink-0"
                          loading={globalActionKey === state.key}
                          onClick={() => void restoreGlobally(state.key)}
                        >
                          恢复全员提醒
                        </Button>
                      ) : adminDismissed && canManage ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mr-3 shrink-0"
                          loading={restoringKey === state.key}
                          onClick={() => void restoreDismissal(state.key)}
                        >
                          恢复提醒
                        </Button>
                      ) : null}
                      {canManageGlobal && canManage && !globalDismissed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mr-3 shrink-0"
                          loading={globalActionKey === state.key}
                          onClick={() => void dismissGlobally(state.key)}
                        >
                          全员忽略
                        </Button>
                      )}
                    </div>
                  );
                })}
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
