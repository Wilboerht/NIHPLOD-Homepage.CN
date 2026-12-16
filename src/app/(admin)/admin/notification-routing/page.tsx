"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, LockKeyhole, RefreshCw, Send, ShieldAlert } from "lucide-react";
import { Alert } from "@/components/admin/Alert";
import {
  AdminHubTabs,
  AdminSearchInput,
  DataTable,
  ListToolbar,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  type Column,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dropdown } from "@/components/ui/Dropdown";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";
import { useFreshTotpConfirm } from "@/hooks/useFreshTotpConfirm";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { apiPatch, apiPost, ApiError, getApiErrorMessage } from "@/lib/api-client";
import { formatDateTimeSeconds } from "@/lib/format";
import { getStatusLabel } from "@/lib/admin-status";
import {
  WECOM_EVENT_CATEGORIES,
  getWecomEventDefinition,
  type WecomEventCategory,
  type WecomEventState,
  type WecomEventTargetState,
  type WecomRouteSource,
} from "@/lib/wecom-events";

interface TargetConfig {
  id: "main" | "ops" | "jobs" | "alerts";
  label: string;
  configured: boolean;
  envName?: string;
  reason?: string;
}

interface RecentOutboxItem {
  id: string;
  eventType: string;
  eventKey: string | null;
  target: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

interface RoutingData {
  targets: TargetConfig[];
  events: WecomEventState[];
  recentOutbox: {
    items: RecentOutboxItem[];
    counts: Record<string, number>;
  };
  capabilities: {
    canWrite: boolean;
    canManageMain: boolean;
    canManageCritical: boolean;
    canTestMain: boolean;
  };
  now: string;
}

interface MuteDialogState {
  event: WecomEventState;
  mode: "mute" | "restore";
}

const TARGET_ORDER = ["main", "ops", "jobs", "alerts"] as const;
const HOUR_MS = 60 * 60 * 1000;

function muteRestoreIso(hours: number): string {
  return new Date(Date.now() + hours * HOUR_MS).toISOString();
}

const SOURCE_LABELS: Record<WecomRouteSource, string> = {
  default: "默认",
  override: "已覆盖",
  muted: "已静音",
  unconfigured: "未配置",
};

function sortTargets(targets: WecomEventTargetState[]): WecomEventTargetState[] {
  return [...targets].sort(
    (a, b) => TARGET_ORDER.indexOf(a.target) - TARGET_ORDER.indexOf(b.target)
  );
}

function hasCriticalMain(event: WecomEventState): boolean {
  return (
    event.critical && event.targets.some((target) => target.target === "main" && target.allowed)
  );
}

function hasAbnormalRoute(event: WecomEventState): boolean {
  return event.targets.some(
    (target) =>
      target.allowed &&
      (!target.configured || !target.enabled || target.source === "muted")
  );
}

function hasCustomRoute(event: WecomEventState): boolean {
  return event.targets.some(
    (target) => target.allowed && target.source === "override" && target.enabled
  );
}

function hasMutedRoute(event: WecomEventState): boolean {
  return event.targets.some((target) => target.allowed && target.source === "muted");
}

function targetText(state: WecomEventTargetState | undefined): string {
  if (!state) return "-";
  if (!state.allowed) return "不允许";
  if (state.source === "muted" && state.mutedUntil) {
    return `已静音至 ${formatDateTimeSeconds(state.mutedUntil)}`;
  }
  if (!state.configured) return "未配置 Webhook";
  if (!state.enabled) return state.source === "override" ? "已关闭" : "未启用";
  return SOURCE_LABELS[state.source];
}

function RoutingSkeleton() {
  return (
    <PageStack>
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-10 w-full max-w-xl" />
      {Array.from({ length: 4 }).map((_, index) => (
        <Skeleton key={index} className="h-40 w-full" />
      ))}
    </PageStack>
  );
}

function NotificationRoutingContent() {
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { can } = useAdminPermissions();
  const canReadAudit = can("audit:read");
  const { requireTotp, totpModal } = useTotpConfirm();
  const { requireFreshTotp, freshTotpModal } = useFreshTotpConfirm();
  const {
    data,
    loading,
    error,
    refresh: load,
  } = useAdminListQuery<RoutingData>({
    path: "/api/admin/notification-routing",
    params: {},
  });
  const categoryParam = searchParams.get("category") ?? "";
  const category: "" | WecomEventCategory = WECOM_EVENT_CATEGORIES.some(
    (entry) => entry.key === categoryParam
  )
    ? (categoryParam as WecomEventCategory)
    : "";
  const q = searchParams.get("q")?.trim() ?? "";
  const abnormalOnly = searchParams.get("abnormal") === "1";
  const changedOnly = searchParams.get("changed") === "1";
  const mutedOnly = searchParams.get("muted") === "1";
  const [actingKey, setActingKey] = useState("");
  const [muteDialog, setMuteDialog] = useState<MuteDialogState | null>(null);
  const [muteReason, setMuteReason] = useState("");
  const [muteHours, setMuteHours] = useState("6");
  const [muteRestoreAt, setMuteRestoreAt] = useState<string | null>(null);
  const [muteSubmitting, setMuteSubmitting] = useState(false);
  const [testTarget, setTestTarget] = useState("");

  const updateParams = (updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(updates).forEach(([key, value]) => {
      if (!value) params.delete(key);
      else params.set(key, value);
    });
    const query = params.toString();
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
  };

  const activeFilterCount =
    Number(Boolean(q)) +
    Number(Boolean(category)) +
    Number(abnormalOnly) +
    Number(changedOnly) +
    Number(mutedOnly);

  const clearFilters = () =>
    updateParams({ q: null, category: null, abnormal: null, changed: null, muted: null });

  const visibleEvents = useMemo(() => {
    const needle = q.toLocaleLowerCase("zh-CN");
    return (data?.events ?? []).filter((event) => {
      if (category && event.category !== category) return false;
      if (abnormalOnly && !hasAbnormalRoute(event)) return false;
      if (changedOnly && !hasCustomRoute(event)) return false;
      if (mutedOnly && !hasMutedRoute(event)) return false;
      if (!needle) return true;
      return [event.label, event.key, event.description ?? ""].some((value) =>
        value.toLocaleLowerCase("zh-CN").includes(needle)
      );
    });
  }, [abnormalOnly, category, changedOnly, data?.events, mutedOnly, q]);

  const routeSummary = useMemo(() => {
    const events = data?.events ?? [];
    return {
      abnormal: events.filter(hasAbnormalRoute).length,
      custom: events.filter(hasCustomRoute).length,
      muted: events.filter(hasMutedRoute).length,
    };
  }, [data?.events]);

  const outboxPending = data?.recentOutbox.counts.PENDING ?? 0;
  const outboxDead = data?.recentOutbox.counts.DEAD ?? 0;

  const updateRoute = async (
    event: WecomEventState,
    target: WecomEventTargetState,
    payload: { enabled: boolean; mutedUntil?: string | null; reason?: string; totpCode?: string }
  ) => {
    const key = `${event.key}:${target.target}`;
    setActingKey(key);
    try {
      const run = () =>
        apiPatch("/api/admin/notification-routing", {
          eventKey: event.key,
          target: target.target,
          ...payload,
        });
      try {
        await run();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return false;
        await run();
      }
      toast.success("通知路由已更新");
      await load();
      return true;
    } catch (err) {
      toast.error(getApiErrorMessage(err, "更新通知路由失败"));
      void load();
      return false;
    } finally {
      setActingKey("");
    }
  };

  const handleToggle = async (event: WecomEventState, target: WecomEventTargetState) => {
    if (event.critical && target.target === "main" && target.allowed) {
      const mode = target.enabled ? "mute" : "restore";
      setMuteReason("");
      setMuteHours("6");
      setMuteRestoreAt(mode === "mute" ? muteRestoreIso(6) : null);
      setMuteDialog({ event, mode });
      return;
    }
    await updateRoute(event, target, { enabled: !target.enabled });
  };

  const confirmCriticalChange = async () => {
    if (!muteDialog) return;
    if (muteReason.trim().length < 2) {
      toast.error("请填写至少 2 字的原因");
      return;
    }
    setMuteSubmitting(true);
    try {
      const code = await requireFreshTotp(
        "critical 综合管理群路由变更需要一次性二次验证码，验证后不会缓存。"
      );
      if (!code) return;
      const target = muteDialog.event.targets.find((item) => item.target === "main");
      if (!target) return;
      const mutedUntil = muteDialog.mode === "mute" ? muteRestoreIso(Number(muteHours)) : null;
      const ok = await updateRoute(muteDialog.event, target, {
        enabled: muteDialog.mode === "restore",
        mutedUntil,
        reason: muteReason.trim(),
        totpCode: code,
      });
      if (ok) {
        setMuteDialog(null);
        setMuteReason("");
      }
    } finally {
      setMuteSubmitting(false);
    }
  };

  const handleTestSend = async (target: TargetConfig) => {
    setTestTarget(target.id);
    try {
      const run = () => apiPost("/api/admin/notification-routing/test", { target: target.id });
      try {
        await run();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await run();
      }
      toast.success(`已发送测试消息到${target.label}`);
    } catch (err) {
      toast.error(getApiErrorMessage(err, "测试发送失败"));
    } finally {
      setTestTarget("");
    }
  };

  const targetLabel = (targetId: string) =>
    (data?.targets ?? []).find((target) => target.id === targetId)?.label ?? targetId;

  const targetConfig = (targetId: string) =>
    (data?.targets ?? []).find((target) => target.id === targetId);

  const targetBadgeText = (target: TargetConfig) => {
    if (target.configured) return `${target.label}：已配置`;
    if (target.reason?.includes("共用")) return `${target.label}：未配置（共用 Webhook）`;
    return `${target.label}：未配置${target.envName ? `（${target.envName}）` : ""}`;
  };

  const targetConfigTitle = (target: TargetConfig) =>
    target.configured
      ? target.envName
        ? `${target.envName} 已配置`
        : "Webhook 已配置"
      : target.reason ?? (target.envName ? `未配置环境变量 ${target.envName}` : "未配置 Webhook");

  const testDisabledReason = (target: TargetConfig): string | null => {
    if (!data?.capabilities.canWrite) return "当前账号无通知修改权限";
    if (!target.configured) return targetConfigTitle(target);
    if (target.id === "main" && !data?.capabilities.canTestMain) return "仅 owner 可测试综合管理群";
    if (testTarget) return "正在测试发送，请稍候";
    return null;
  };

  const outboxHref = (status: string) =>
    `/admin/notification-outbox?channel=WECOM&status=${encodeURIComponent(status)}`;

  const outboxEventLabel = (item: RecentOutboxItem) => {
    const definition = item.eventKey ? getWecomEventDefinition(item.eventKey) : null;
    return definition?.label ?? item.eventKey ?? item.eventType;
  };

  const categoryLabel = (categoryKey: WecomEventCategory) =>
    WECOM_EVENT_CATEGORIES.find((entry) => entry.key === categoryKey)?.label ?? categoryKey;

  const renderTargetControl = (event: WecomEventState, targetId: string) => {
    const target = sortTargets(event.targets).find((item) => item.target === targetId);
    if (!target || !target.allowed) {
      return (
        <span className="text-xs text-ink-faint" title="该事件不允许投递到此群">
          不适用
        </span>
      );
    }
    const config = targetConfig(targetId);
    if (!target.configured) {
      return (
        <span
          className="text-center text-xs text-status-warning-strong"
          title={config ? targetConfigTitle(config) : "目标群未配置 Webhook"}
        >
          未配置
        </span>
      );
    }
    const acting = actingKey === `${event.key}:${target.target}`;
    const disabled = !data?.capabilities.canWrite || acting;
    const criticalMain = event.critical && target.target === "main";
    const canManageMain = data?.capabilities.canManageMain ?? false;

    if (criticalMain) {
      return (
        <div className="flex flex-col items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || !data?.capabilities.canManageCritical}
            onClick={() => void handleToggle(event, target)}
          >
            {target.source === "muted" ? "恢复" : "临时静音"}
          </Button>
          <span className="text-center text-xs text-ink-muted">{targetText(target)}</span>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center gap-1">
        <Switch
          ariaLabel={`${event.label} 投递到 ${targetLabel(targetId)}`}
          checked={target.enabled}
          disabled={disabled || (target.target === "main" && !canManageMain)}
          onChange={() => void handleToggle(event, target)}
        />
        <span className="text-center text-xs text-ink-muted">
          {target.target === "main" && !canManageMain ? "仅 owner" : targetText(target)}
        </span>
      </div>
    );
  };

  const eventColumn: Column<WecomEventState> = {
    key: "event",
    title: "事件",
    render: (_, event) => (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-sm font-medium text-ink">{event.label}</p>
          {hasCriticalMain(event) && (
            <Badge variant="warning" size="sm">
              <span className="inline-flex items-center gap-1">
                <LockKeyhole className="h-3 w-3" />
                强制 main
              </span>
            </Badge>
          )}
          {hasCustomRoute(event) && (
            <Badge variant="info" size="sm" title="与默认路由不同的自定义启用">
              已自定义
            </Badge>
          )}
        </div>
        <p
          className="mt-0.5 truncate text-xs text-ink-muted"
          title={event.description ? `${event.key} · ${event.description}` : event.key}
        >
          <span className="font-mono">{event.key}</span>
          {event.description && <span> · {event.description}</span>}
        </p>
      </div>
    ),
  };

  const categoryColumn: Column<WecomEventState> = {
    key: "category",
    title: "分类",
    width: "120px",
    align: "center",
    render: (_, event) => (
      <Badge variant="secondary" size="sm">
        {categoryLabel(event.category)}
      </Badge>
    ),
  };

  const targetColumns: Column<WecomEventState>[] = TARGET_ORDER.map((targetId) => {
    const config = targetConfig(targetId);
    const configured = config?.configured;
    return {
      key: `target-${targetId}`,
      title: (
        <span
          className="inline-flex flex-wrap items-center justify-center gap-1.5"
          title={config ? targetConfigTitle(config) : undefined}
        >
          {targetLabel(targetId)}
          <span
            className={
              configured
                ? "text-xs font-normal text-status-success-strong"
                : "text-xs font-normal text-status-warning-strong"
            }
          >
            {configured ? "已配置" : "未配置"}
          </span>
        </span>
      ),
      width: "140px",
      align: "center",
      render: (_, event) => renderTargetControl(event, targetId),
    };
  });

  const eventColumns = [eventColumn, ...(category ? [] : [categoryColumn]), ...targetColumns];

  if (loading && !data) return <RoutingSkeleton />;

  return (
    <PageStack>
      <PageHeader
        title="通知路由"
        description="控制每类企业微信事件投递到综合管理群、运营群、招聘群或技术告警群；Webhook 地址继续保存在环境变量，页面不读取、不展示、不编辑。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={loading}
              onClick={() => void load()}
            >
              刷新
            </Button>
            {canReadAudit && (
              <Button asChild variant="outline" size="sm">
                <Link href="/admin/audit-logs?action=wecom_route_update">路由变更审计</Link>
              </Button>
            )}
          </div>
        }
      />

      <AdminHubTabs section="notifications" />

      {error && (
        <Alert
          tone="danger"
          density="md"
          icon={<ShieldAlert className="h-4 w-4" />}
          action={
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={() => void load()}
            >
              重试
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      <PanelCard>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            aria-pressed={abnormalOnly}
            onClick={() =>
              updateParams(
                abnormalOnly
                  ? { abnormal: null }
                  : { abnormal: "1", changed: null, muted: null }
              )
            }
            className={`rounded-control border px-3 py-2 text-left transition-colors ${
              abnormalOnly
                ? "border-brand-primary bg-brand-primary/5"
                : "border-line bg-surface hover:bg-surface-muted"
            }`}
          >
            <span className="block text-xs text-ink-muted">需关注</span>
            <span className="mt-0.5 block text-xl font-semibold text-ink">
              {routeSummary.abnormal}
            </span>
            <span className="block text-xs text-ink-muted">未配置 / 关闭 / 静音</span>
          </button>
          <button
            type="button"
            aria-pressed={changedOnly}
            onClick={() =>
              updateParams(
                changedOnly
                  ? { changed: null }
                  : { changed: "1", abnormal: null, muted: null }
              )
            }
            className={`rounded-control border px-3 py-2 text-left transition-colors ${
              changedOnly
                ? "border-brand-primary bg-brand-primary/5"
                : "border-line bg-surface hover:bg-surface-muted"
            }`}
          >
            <span className="block text-xs text-ink-muted">已自定义</span>
            <span className="mt-0.5 block text-xl font-semibold text-ink">
              {routeSummary.custom}
            </span>
            <span className="block text-xs text-ink-muted">与默认路由不同</span>
          </button>
          <button
            type="button"
            aria-pressed={mutedOnly}
            onClick={() =>
              updateParams(
                mutedOnly ? { muted: null } : { muted: "1", abnormal: null, changed: null }
              )
            }
            className={`rounded-control border px-3 py-2 text-left transition-colors ${
              mutedOnly
                ? "border-brand-primary bg-brand-primary/5"
                : "border-line bg-surface hover:bg-surface-muted"
            }`}
          >
            <span className="block text-xs text-ink-muted">当前静音</span>
            <span className="mt-0.5 block text-xl font-semibold text-ink">
              {routeSummary.muted}
            </span>
            <span className="block text-xs text-ink-muted">critical 临时静音</span>
          </button>
          <Link
            href={outboxHref("DEAD")}
            className="rounded-control border border-line bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-muted"
          >
            <span className="block text-xs text-ink-muted">WeCom 队列</span>
            <span className="mt-0.5 block text-xl font-semibold text-ink">{outboxDead}</span>
            <span className="block text-xs text-ink-muted">
              死信 {outboxDead} · 待处理 {outboxPending}
            </span>
          </Link>
        </div>
      </PanelCard>

      <PanelCard>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink">目标状态</span>
              {(data?.targets ?? []).map((target) => (
                <Badge
                  key={target.id}
                  variant={target.configured ? "success" : "warning"}
                  size="sm"
                  title={targetConfigTitle(target)}
                >
                  {targetBadgeText(target)}
                </Badge>
              ))}
            </div>
            <details className="group max-w-2xl text-xs text-ink-muted">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs text-ink-muted transition-colors hover:text-ink">
                路由规则说明
                <ChevronDown
                  className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <p className="mt-1 leading-relaxed">
                综合管理群的 critical 变更仅 owner 可操作；仍需投递综合管理群的 critical
                审批事件只允许临时静音，最长 24
                小时。系统告警与安全审计默认进入技术告警群，例行审计摘要默认仅站内。
              </p>
            </details>
          </div>
          <div className="flex flex-col gap-2 lg:items-end">
            <Dropdown
              align="end"
              menuAriaLabel="选择测试发送目标"
              triggerAriaLabel="测试发送通知"
              trigger={
                <span className="inline-flex h-8 items-center gap-2 rounded-control border border-line-strong bg-surface px-3 text-sm font-medium text-ink/80 transition-colors hover:bg-surface-muted max-sm:min-h-11">
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {testTarget ? "测试发送中…" : "测试发送"}
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </span>
              }
              items={(data?.targets ?? []).map((target) => {
                const reason = testDisabledReason(target);
                return {
                  label: (
                    <span title={reason ?? undefined}>
                      {target.label}
                      {!target.configured ? "（未配置）" : ""}
                    </span>
                  ),
                  icon: <Send className="h-3.5 w-3.5" />,
                  disabled: Boolean(reason),
                  onClick: () => void handleTestSend(target),
                };
              })}
            />
            {!data?.capabilities.canWrite && (
              <span className="text-xs text-ink-muted">当前账号无通知修改权限，仅可查看。</span>
            )}
          </div>
        </div>
      </PanelCard>

      <ListToolbar
        actions={<span className="text-xs text-ink-muted">共 {visibleEvents.length} 个事件</span>}
        activeCount={activeFilterCount}
        onClear={clearFilters}
      >
        <AdminSearchInput
          value={q}
          onCommit={(next) => updateParams({ q: next || null })}
          ariaLabel="搜索通知事件"
          placeholder="搜索事件名称 / key / 描述"
          className="min-w-[220px] flex-1"
        />
        <div className="w-full sm:w-44">
          <Select
            size="sm"
            aria-label="筛选事件分类"
            value={category}
            onChange={(event) => updateParams({ category: event.target.value || null })}
            options={[
              { value: "", label: "全部分类" },
              ...WECOM_EVENT_CATEGORIES.map((entry) => ({
                value: entry.key,
                label: entry.label,
              })),
            ]}
          />
        </div>
        <Switch
          label="仅异常"
          checked={abnormalOnly}
          onChange={(checked) =>
            updateParams(
              checked
                ? { abnormal: "1", changed: null, muted: null }
                : { abnormal: null }
            )
          }
        />
      </ListToolbar>

      <PanelCard padding="none">
        <DataTable
          columns={eventColumns}
          data={visibleEvents}
          rowKey="key"
          density="compact"
          tableLayout="fixed"
          minWidth="880px"
          stickyFirstColumn
          ariaLabel="通知路由事件"
          emptyText="暂无通知事件"
          isFiltered={activeFilterCount > 0}
          onClearFilters={clearFilters}
          mobileCard={(event) => (
            <div className="space-y-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-sm font-medium text-ink">{event.label}</p>
                  {hasCriticalMain(event) && (
                    <Badge variant="warning" size="sm">
                      <span className="inline-flex items-center gap-1">
                        <LockKeyhole className="h-3 w-3" />
                        强制 main
                      </span>
                    </Badge>
                  )}
                  {hasCustomRoute(event) && (
                    <Badge variant="info" size="sm" title="与默认路由不同的自定义启用">
                      已自定义
                    </Badge>
                  )}
                  {!category && (
                    <Badge variant="secondary" size="sm">
                      {categoryLabel(event.category)}
                    </Badge>
                  )}
                </div>
                <p
                  className="truncate text-xs text-ink-muted"
                  title={event.description ? `${event.key} · ${event.description}` : event.key}
                >
                  <span className="font-mono">{event.key}</span>
                  {event.description && <span> · {event.description}</span>}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 border-t border-line pt-3 sm:grid-cols-4">
                {TARGET_ORDER.map((targetId) => (
                  <div key={targetId} className="flex flex-col items-center gap-1">
                    <span className="text-xs text-ink-muted">{targetLabel(targetId)}</span>
                    {renderTargetControl(event, targetId)}
                  </div>
                ))}
              </div>
            </div>
          )}
        />
      </PanelCard>

      <PanelCard className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink">最近 WeCom 队列（最近 8 条）</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              仅展示最近入队/失败记录；成功即时发送请到「事务通知」与「告警历史」查看。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(data?.recentOutbox.counts ?? {}).map(([status, count]) => (
              <Link
                key={status}
                href={outboxHref(status)}
                title={`查看${getStatusLabel("notification", status)}队列`}
              >
                <Badge variant="secondary" size="sm" className="transition-colors hover:bg-brand-primary/10">
                  {getStatusLabel("notification", status)}：{count}
                </Badge>
              </Link>
            ))}
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/notification-outbox">查看全部队列</Link>
            </Button>
            {canReadAudit && (
              <Button asChild variant="ghost" size="sm">
                <Link href="/admin/alerts">告警历史</Link>
              </Button>
            )}
          </div>
        </div>
        {(data?.recentOutbox.items.length ?? 0) === 0 ? (
          <p className="text-sm text-ink-muted">暂无 WeCom 队列记录。</p>
        ) : (
          <div className="space-y-2">
            {data?.recentOutbox.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-ink">{outboxEventLabel(item)}</p>
                  <p className="truncate text-xs text-ink-muted">
                    {item.eventKey ? `${item.eventKey} · ` : ""}
                    {item.target ? `${targetLabel(item.target)} · ` : ""}
                    {formatDateTimeSeconds(item.createdAt)} · 尝试 {item.attempts}
                  </p>
                  {item.lastError && (
                    <p className="truncate text-xs text-status-danger-fg">{item.lastError}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge domain="notification" status={item.status} />
                  <Button asChild variant="ghost" size="sm">
                    <Link href={outboxHref(item.status)}>查看</Link>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </PanelCard>

      <Modal
        open={!!muteDialog}
        onClose={() => setMuteDialog(null)}
        title={muteDialog?.mode === "restore" ? "恢复综合管理群通知" : "临时静音综合管理群"}
        size="sm"
        closeOnBackdrop={false}
        closeOnEscape={!muteSubmitting}
        closeGuard={() => !muteSubmitting}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={muteSubmitting}
              onClick={() => setMuteDialog(null)}
            >
              取消
            </Button>
            <Button
              size="sm"
              loading={muteSubmitting}
              disabled={muteReason.trim().length < 2}
              onClick={() => void confirmCriticalChange()}
            >
              确认
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Alert tone="warning" density="sm" icon={null}>
            {muteDialog?.mode === "restore"
              ? "恢复后该事件会继续按默认路由投递到综合管理群。"
              : "仅临时静音该事件到综合管理群，最长 24 小时；到期自动恢复。其他目标不受影响。"}
          </Alert>
          {muteDialog?.mode === "mute" && (
            <>
              <Select
                label="静音时长"
                value={muteHours}
                onChange={(event) => {
                  const nextHours = event.target.value;
                  setMuteHours(nextHours);
                  setMuteRestoreAt(muteRestoreIso(Number(nextHours)));
                }}
                options={[
                  { value: "1", label: "1 小时" },
                  { value: "6", label: "6 小时" },
                  { value: "12", label: "12 小时" },
                  { value: "24", label: "24 小时" },
                ]}
              />
              <p className="text-xs text-ink-muted">
                预计自动恢复时间：
                {muteRestoreAt ? formatDateTimeSeconds(muteRestoreAt) : "-"}
              </p>
            </>
          )}
          <Input
            label="原因（至少 2 字）"
            value={muteReason}
            onChange={(event) => setMuteReason(event.target.value)}
            placeholder="例如：维护期间临时静音，完成后恢复"
            maxLength={500}
          />
          <p className="text-xs text-ink-muted">
            已输入 {muteReason.trim().length}/500 字；需要 owner 权限并输入一次性二次验证码，操作会写入审计。
          </p>
        </div>
      </Modal>
      {totpModal}
      {freshTotpModal}
    </PageStack>
  );
}

export default function NotificationRoutingPage() {
  return (
    <RequirePermission permission="notifications:read">
      <NotificationRoutingContent />
    </RequirePermission>
  );
}
