"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, LockKeyhole, RefreshCw, Send, ShieldAlert } from "lucide-react";
import { Alert } from "@/components/admin/Alert";
import {
  AdminHubTabs,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useFreshTotpConfirm } from "@/hooks/useFreshTotpConfirm";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { apiGet, apiPatch, apiPost, ApiError, getApiErrorMessage } from "@/lib/api-client";
import { formatDateTimeSeconds } from "@/lib/format";
import { getStatusLabel } from "@/lib/admin-status";
import {
  WECOM_EVENT_CATEGORIES,
  type WecomEventCategory,
  type WecomEventState,
  type WecomEventTargetState,
  type WecomRouteSource,
} from "@/lib/wecom-events";

interface TargetConfig {
  id: "main" | "ops" | "jobs";
  label: string;
  configured: boolean;
}

interface RecentOutboxItem {
  id: string;
  eventType: string;
  eventKey: string | null;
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
  };
  now: string;
}

interface MuteDialogState {
  event: WecomEventState;
  mode: "mute" | "restore";
}

const TARGET_ORDER = ["main", "ops", "jobs"] as const;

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
  const takeLatest = useLatestRequest();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { requireFreshTotp, freshTotpModal } = useFreshTotpConfirm();
  const [data, setData] = useState<RoutingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [category, setCategory] = useState<"" | WecomEventCategory>("");
  const [actingKey, setActingKey] = useState("");
  const [muteDialog, setMuteDialog] = useState<MuteDialogState | null>(null);
  const [muteReason, setMuteReason] = useState("");
  const [muteHours, setMuteHours] = useState("6");
  const [muteSubmitting, setMuteSubmitting] = useState(false);
  const [testTarget, setTestTarget] = useState("");

  const load = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const next = await apiGet<RoutingData>("/api/admin/notification-routing");
      if (!isLatest()) return;
      setData(next);
    } catch (err) {
      if (!isLatest()) return;
      setError(getApiErrorMessage(err, "加载通知路由失败"));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [takeLatest]);

  useEffect(() => {
    deferInEffect(() => void load());
  }, [load]);

  const visibleCategories = useMemo(() => {
    const keys = new Set((data?.events ?? []).map((event) => event.category));
    return WECOM_EVENT_CATEGORIES.filter(
      (entry) => (!category || entry.key === category) && keys.has(entry.key)
    );
  }, [category, data?.events]);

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
      return false;
    } finally {
      setActingKey("");
    }
  };

  const handleToggle = async (event: WecomEventState, target: WecomEventTargetState) => {
    if (event.critical && target.target === "main") {
      setMuteReason("");
      setMuteHours("6");
      setMuteDialog({ event, mode: target.enabled ? "mute" : "restore" });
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
        "安全/审批/系统告警的综合群变更需要一次性二次验证码，验证后不会缓存。"
      );
      if (!code) return;
      const target = muteDialog.event.targets.find((item) => item.target === "main");
      if (!target) return;
      const mutedUntil =
        muteDialog.mode === "mute"
          ? new Date(Date.now() + Number(muteHours) * 60 * 60 * 1000).toISOString()
          : null;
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

  if (loading && !data) return <RoutingSkeleton />;

  return (
    <PageStack>
      <PageHeader
        title="通知路由"
        description="控制每类企业微信事件投递到综合管理群、运营群或招聘群；Webhook 地址继续保存在环境变量，页面不读取、不展示、不编辑。"
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            loading={loading}
            onClick={() => void load()}
          >
            刷新
          </Button>
        }
      />

      <AdminHubTabs section="notifications" />

      {error && (
        <Alert tone="warning" density="md" icon={<ShieldAlert className="h-4 w-4" />}>
          {error}
        </Alert>
      )}

      <PanelCard className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-muted">目标状态</span>
          {(data?.targets ?? []).map((target) => (
            <Badge key={target.id} variant={target.configured ? "success" : "warning"} size="sm">
              {target.label}：{target.configured ? "已配置" : "未配置"}
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <div className="w-full sm:w-44">
            <Select
              size="sm"
              aria-label="筛选事件分类"
              value={category}
              onChange={(event) => setCategory(event.target.value as "" | WecomEventCategory)}
              options={[
                { value: "", label: "全部分类" },
                ...WECOM_EVENT_CATEGORIES.map((entry) => ({
                  value: entry.key,
                  label: entry.label,
                })),
              ]}
            />
          </div>
          <span className="text-xs text-ink-muted">
            综合管理群的 critical 变更仅 owner 可操作；安全/审批/系统告警只允许临时静音，最长 24
            小时。
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className="text-sm text-ink-muted">测试发送</span>
          {(data?.targets ?? []).map((target) => (
            <Button
              key={target.id}
              variant="outline"
              size="sm"
              leftIcon={<Send className="h-3.5 w-3.5" />}
              disabled={!data?.capabilities.canWrite || !target.configured}
              loading={testTarget === target.id}
              onClick={() => void handleTestSend(target)}
            >
              {target.label}
            </Button>
          ))}
          {!data?.capabilities.canWrite && (
            <span className="text-xs text-ink-muted">当前账号无通知修改权限，仅可查看。</span>
          )}
        </div>
      </PanelCard>

      {visibleCategories.length === 0 ? (
        <Empty
          icon={<Bell className="h-8 w-8 text-ink-muted" />}
          title="暂无通知事件"
          description="当前筛选下没有可配置的事件。"
        />
      ) : (
        visibleCategories.map((categoryEntry) => {
          const events = (data?.events ?? []).filter(
            (event) => event.category === categoryEntry.key
          );
          return (
            <PanelCard key={categoryEntry.key} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">{categoryEntry.label}</h2>
                <span className="text-xs text-ink-muted">{events.length} 个事件</span>
              </div>
              <div className="overflow-x-auto">
                <div className="min-w-[640px] space-y-2">
                  <div className="grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(90px,auto))] items-center gap-2 border-b border-line pb-2 text-xs text-ink-muted">
                    <span>事件</span>
                    {(data?.targets ?? []).map((target) => (
                      <span key={target.id} className="text-center">
                        {target.label}
                      </span>
                    ))}
                  </div>
                  {events.map((event) => (
                    <div
                      key={event.key}
                      className="grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(90px,auto))] items-center gap-2 rounded-control border border-line px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-medium text-ink">{event.label}</p>
                          {event.critical && (
                            <Badge variant="warning" size="sm">
                              <span className="inline-flex items-center gap-1">
                                <LockKeyhole className="h-3 w-3" />
                                强制 main
                              </span>
                            </Badge>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-xs text-ink-muted">
                          {event.key}
                        </p>
                        {event.description && (
                          <p className="mt-0.5 truncate text-xs text-ink-muted">
                            {event.description}
                          </p>
                        )}
                      </div>
                      {TARGET_ORDER.map((targetId) => {
                        const target = sortTargets(event.targets).find(
                          (item) => item.target === targetId
                        );
                        if (!target) return <span key={targetId} />;
                        const acting = actingKey === `${event.key}:${target.target}`;
                        const disabled =
                          !data?.capabilities.canWrite ||
                          !target.allowed ||
                          !target.configured ||
                          acting;
                        const criticalMain = event.critical && target.target === "main";
                        const canManageMain = data?.capabilities.canManageMain ?? false;

                        return (
                          <div key={target.target} className="flex flex-col items-center gap-1">
                            {criticalMain ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={
                                    !target.allowed ||
                                    !data?.capabilities.canManageCritical ||
                                    acting
                                  }
                                  onClick={() => void handleToggle(event, target)}
                                >
                                  {target.source === "muted" ? "恢复" : "临时静音"}
                                </Button>
                                <span className="text-center text-xs text-ink-muted">
                                  {targetText(target)}
                                </span>
                              </>
                            ) : (
                              <>
                                <Switch
                                  ariaLabel={`${event.label} 投递到 ${target.target}`}
                                  checked={target.enabled}
                                  disabled={
                                    disabled || (target.target === "main" && !canManageMain)
                                  }
                                  onChange={() => void handleToggle(event, target)}
                                />
                                <span className="text-center text-xs text-ink-muted">
                                  {!target.allowed
                                    ? "—"
                                    : target.target === "main" && !canManageMain
                                      ? "仅 owner"
                                      : targetText(target)}
                                </span>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </PanelCard>
          );
        })
      )}

      <PanelCard className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink">最近 WeCom 队列</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              仅展示最近入队/失败记录；成功即时发送请到「事务通知」与「告警历史」查看。
            </p>
          </div>
          <div className="flex flex-wrap gap-1">
            {Object.entries(data?.recentOutbox.counts ?? {}).map(([status, count]) => (
              <Badge key={status} variant="secondary" size="sm">
                {getStatusLabel("notification", status)}：{count}
              </Badge>
            ))}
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
                  <p className="truncate text-sm text-ink">{item.eventKey ?? item.eventType}</p>
                  <p className="text-xs text-ink-muted">
                    {formatDateTimeSeconds(item.createdAt)} · 尝试 {item.attempts}
                  </p>
                  {item.lastError && (
                    <p className="truncate text-xs text-status-danger-fg">{item.lastError}</p>
                  )}
                </div>
                <StatusBadge domain="notification" status={item.status} />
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
      >
        <div className="space-y-4">
          <Alert tone="warning" density="sm" icon={null}>
            {muteDialog?.mode === "restore"
              ? "恢复后该事件会继续按默认路由投递到综合管理群。"
              : "仅临时静音该事件到综合管理群，最长 24 小时；到期自动恢复。其他目标不受影响。"}
          </Alert>
          {muteDialog?.mode === "mute" && (
            <Select
              label="静音时长"
              value={muteHours}
              onChange={(event) => setMuteHours(event.target.value)}
              options={[
                { value: "1", label: "1 小时" },
                { value: "6", label: "6 小时" },
                { value: "12", label: "12 小时" },
                { value: "24", label: "24 小时" },
              ]}
            />
          )}
          <Input
            label="原因"
            value={muteReason}
            onChange={(event) => setMuteReason(event.target.value)}
            placeholder="例如：维护期间临时静音，完成后恢复"
            maxLength={500}
          />
          <p className="text-xs text-ink-muted">
            需要 owner 权限并输入一次性二次验证码，操作会写入审计。
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setMuteDialog(null)}>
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
