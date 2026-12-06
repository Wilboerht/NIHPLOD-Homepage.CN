"use client";

/**
 * 定时任务监控页面（仅超级管理员）
 * - 展示任务清单与最近运行状态（成功/失败/耗时）
 * - 支持手动触发（写审计 run_cron_task）
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Play } from "lucide-react";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { PageHeader } from "@/components/admin/PageHeader";
import {
  Alert,
  DataTable,
  Empty,
  PageStack,
  PanelCard,
  SectionHeading,
  StatusBadge,
  type Column,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/Toast";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { getStatusLabel } from "@/lib/admin-status";
import { formatDateTimeSeconds } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";

const CRON_RUN_STATUSES = ["RUNNING", "SUCCESS", "FAILED", "TIMEOUT", "SKIPPED"] as const;
type CronRunStatus = (typeof CRON_RUN_STATUSES)[number];

interface TaskLastRun {
  id: string;
  status: CronRunStatus | null;
  startedAt: string;
  finishedAt: string | null;
  success: boolean | null;
  trigger: string;
  error: string | null;
  durationMs: number | null;
  heartbeatAt: string | null;
}

interface CronTask {
  key: string;
  name: string;
  cronExpression: string;
  isCleanup: boolean;
  timeoutMs: number;
  lastRun: TaskLastRun | null;
}

interface CronRun {
  id: string;
  taskKey: string | null;
  taskName: string;
  trigger: string;
  status: CronRunStatus | null;
  success: boolean | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  heartbeatAt: string | null;
}

interface RunTarget {
  name: string;
  key: string;
  sourceRunId?: string;
}

function runStatus(
  run: Pick<TaskLastRun, "status" | "success"> | Pick<CronRun, "status" | "success">
): CronRunStatus {
  if (run.status) return run.status;
  return run.success ? "SUCCESS" : "FAILED";
}

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "进行中";
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function triggerLabel(trigger: string): string {
  if (trigger === "manual") return "手动触发";
  if (trigger === "external") return "外部调度";
  return "自动调度";
}

export default function AdminCronTasksPage() {
  return (
    <RequirePermission permission="cron:read">
      <AdminCronTasksContent />
    </RequirePermission>
  );
}

function AdminCronTasksContent() {
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { can: canAdmin } = useAdminPermissions();
  const canRun = canAdmin("cron:run");
  const [tasks, setTasks] = useState<CronTask[]>([]);
  const [recentRuns, setRecentRuns] = useState<CronRun[]>([]);
  const [cronMode, setCronMode] = useState<"local" | "external" | "disabled">("disabled");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [triggerTarget, setTriggerTarget] = useState<RunTarget | null>(null);
  const [triggering, setTriggering] = useState(false);
  const [runFilter, setRunFilter] = useState<"" | CronRunStatus>("");

  // 轮询保护：丢弃过期响应、避免轮询请求重叠、卸载后不再写状态
  const takeLatest = useLatestRequest();
  const inFlightRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchTasks = useCallback(
    async (silent = false) => {
      const isLatest = takeLatest();
      inFlightRef.current += 1;
      if (!silent) setLoading(true);
      try {
        const data = await apiGet<{
          cronEnabled: boolean;
          cronMode: "local" | "external" | "disabled";
          tasks: CronTask[];
          recentRuns: CronRun[];
        }>("/api/admin/cron-tasks", {
          runStatus: runFilter || undefined,
          runLimit: 50,
        });
        if (!mountedRef.current || !isLatest()) return;
        setTasks(data.tasks);
        setRecentRuns(data.recentRuns);
        setCronMode(data.cronMode);
        setLoadError(false);
      } catch (err) {
        if (!mountedRef.current || !isLatest()) return;
        if (!silent) {
          setLoadError(true);
          showError(err instanceof Error ? err.message : "加载定时任务失败");
        }
      } finally {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
        if (mountedRef.current && isLatest() && !silent) setLoading(false);
      }
    },
    [showError, runFilter, takeLatest]
  );

  const hasRunning = recentRuns.some((run) => runStatus(run) === "RUNNING");

  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      // 上一轮请求未返回时跳过本轮；标签页隐藏时也暂停轮询
      if (inFlightRef.current > 0) return;
      if (document.visibilityState !== "visible") return;
      void fetchTasks(true);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [hasRunning, fetchTasks]);

  useEffect(() => {
    deferInEffect(fetchTasks);
  }, [fetchTasks]);

  const handleTrigger = async () => {
    if (!triggerTarget) return;
    setTriggering(true);
    try {
      const submit = () =>
        apiPost<{ message: string }>(
          "/api/admin/cron-tasks",
          {
            ...(triggerTarget.key
              ? { taskKey: triggerTarget.key }
              : { taskName: triggerTarget.name }),
            sourceRunId: triggerTarget.sourceRunId,
          },
          { timeoutMs: 10 * 60 * 1000 }
        );

      let data: { message: string };
      try {
        data = await submit();
      } catch (e) {
        if (!isTotpRequired(e)) throw e;
        const verified = await requireTotp(e instanceof ApiError ? e.code : undefined);
        if (!verified) return;
        data = await submit();
      }
      success(data.message);
      setTriggerTarget(null);
    } catch (e) {
      showError(e instanceof ApiError ? e.message : "任务执行失败");
    } finally {
      setTriggering(false);
      // 成功/失败都刷新，确保"最近运行/失败原因"立即可见
      await fetchTasks();
    }
  };

  const renderTaskAction = (task: CronTask) =>
    canRun ? (
      <Button
        variant="outline"
        size="sm"
        leftIcon={<Play className="h-3.5 w-3.5" />}
        disabled={task.lastRun ? runStatus(task.lastRun) === "RUNNING" : false}
        onClick={() => setTriggerTarget({ name: task.name, key: task.key })}
      >
        {task.lastRun && runStatus(task.lastRun) === "RUNNING" ? "运行中" : "手动执行"}
      </Button>
    ) : (
      <span className="text-xs text-ink-muted">只读</span>
    );

  const taskColumns: Column<CronTask>[] = [
    {
      key: "name",
      title: "任务",
      render: (_value, task) => (
        <div>
          <p className="font-medium text-ink">{task.name}</p>
          <p className="mt-0.5 font-mono text-xs text-ink-muted">{task.cronExpression}</p>
        </div>
      ),
    },
    {
      key: "lastRun",
      title: "最近运行",
      width: "220px",
      render: (_value, task) => (
        <div className="whitespace-nowrap text-ink-secondary">
          <p>{task.lastRun ? formatDateTimeSeconds(task.lastRun.startedAt) : "从未运行"}</p>
          {task.lastRun && (
            <p className="mt-0.5 text-xs text-ink-muted">{triggerLabel(task.lastRun.trigger)}</p>
          )}
        </div>
      ),
    },
    {
      key: "status",
      title: "结果",
      width: "220px",
      render: (_value, task) => {
        if (!task.lastRun) return <Badge variant="secondary">未运行</Badge>;
        const status = runStatus(task.lastRun);
        return (
          <div>
            <StatusBadge domain="cronRun" status={status} />
            {task.lastRun.error && (
              <p
                className="mt-1 max-w-[18rem] truncate text-xs text-status-danger-fg"
                title={task.lastRun.error}
              >
                {task.lastRun.error}
              </p>
            )}
          </div>
        );
      },
    },
    {
      key: "duration",
      title: "耗时",
      width: "100px",
      render: (_value, task) => (
        <span className="whitespace-nowrap text-ink-secondary">
          {task.lastRun ? formatDuration(task.lastRun.startedAt, task.lastRun.finishedAt) : "—"}
        </span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "120px",
      align: "right",
      render: (_value, task) => <div className="text-right">{renderTaskAction(task)}</div>,
    },
  ];

  return (
    <PageStack>
      <PageHeader
        title="定时任务"
        description="查看任务运行状态，支持手动触发；失败原因会保留在最近运行记录中。"
        accessory={
          !loading && !loadError ? (
            <Badge variant={cronMode === "disabled" ? "warning" : "success"}>
              {cronMode === "local"
                ? "本机调度已启用"
                : cronMode === "external"
                  ? "外部调度模式"
                  : "自动调度未启用"}
            </Badge>
          ) : undefined
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            onClick={() => void fetchTasks()}
          >
            刷新
          </Button>
        }
      />

      {/* 未启用提示 */}
      {!loading && !loadError && cronMode === "disabled" && (
        <Alert tone="warning" density="sm">
          当前未启用本机定时任务，也未配置 CRON_SECRET，任务不会自动运行；仍可手动触发。
          生产环境请启用 ENABLE_LOCAL_CRON 或配置外部调度。
        </Alert>
      )}

      {/* 任务列表 */}
      <div className="space-y-2">
        <SectionHeading
          title="任务列表"
          action={
            !loading && !loadError ? (
              <span className="text-xs text-ink-muted">共 {tasks.length} 个任务</span>
            ) : undefined
          }
        />
        <DataTable
          columns={taskColumns}
          data={tasks}
          loading={loading}
          error={loadError ? "加载定时任务失败" : null}
          onRetry={() => void fetchTasks()}
          rowKey="key"
          minWidth="720px"
          emptyText="暂无定时任务"
          ariaLabel="定时任务列表"
          mobileCard={(task) => (
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{task.name}</p>
                  <p className="mt-0.5 font-mono text-xs text-ink-muted">{task.cronExpression}</p>
                </div>
                {!task.lastRun ? (
                  <Badge variant="secondary" className="shrink-0">
                    未运行
                  </Badge>
                ) : (
                  <StatusBadge
                    domain="cronRun"
                    status={runStatus(task.lastRun)}
                    className="shrink-0"
                  />
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-ink-secondary">
                <span>
                  最近：{task.lastRun ? formatDateTimeSeconds(task.lastRun.startedAt) : "—"}
                </span>
                <span>
                  耗时：
                  {task.lastRun
                    ? formatDuration(task.lastRun.startedAt, task.lastRun.finishedAt)
                    : "—"}
                </span>
                {task.lastRun && (
                  <span className="col-span-2 text-ink-muted">
                    {triggerLabel(task.lastRun.trigger)}
                  </span>
                )}
              </div>
              {task.lastRun && task.lastRun.error && (
                <p
                  className="mt-1 line-clamp-2 text-xs text-status-danger-fg"
                  title={task.lastRun.error}
                >
                  {task.lastRun.error}
                </p>
              )}
              <div className="mt-2 flex justify-end border-t border-line pt-2">
                {renderTaskAction(task)}
              </div>
            </div>
          )}
        />
      </div>

      <PanelCard padding="none">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-sm font-medium text-ink">最近运行记录</h2>
          <div className="flex items-center gap-2">
            <div className="w-32">
              <Select
                size="sm"
                aria-label="按运行状态筛选"
                value={runFilter}
                onChange={(event) => setRunFilter(event.target.value as "" | CronRunStatus)}
                options={[
                  { value: "", label: "全部状态" },
                  ...CRON_RUN_STATUSES.map((value) => ({
                    value,
                    label: getStatusLabel("cronRun", value),
                  })),
                ]}
              />
            </div>
            <span className="text-xs text-ink-muted">最近 {recentRuns.length} 条</span>
          </div>
        </div>
        {recentRuns.length === 0 ? (
          <Empty title="暂无运行记录" className="py-10" />
        ) : (
          <div className="divide-y divide-line">
            {recentRuns.map((run) => {
              const status = runStatus(run);
              return (
                <div key={run.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusBadge domain="cronRun" status={status} />
                      <span className="truncate text-sm font-medium text-ink">{run.taskName}</span>
                      <span className="text-xs text-ink-muted">{triggerLabel(run.trigger)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="whitespace-nowrap text-xs text-ink-muted">
                        {formatDateTimeSeconds(run.startedAt)} ·{" "}
                        {formatDuration(run.startedAt, run.finishedAt)}
                      </span>
                      {canRun && status !== "RUNNING" && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setTriggerTarget({
                              name: run.taskName,
                              key: run.taskKey ?? "",
                              sourceRunId: run.id,
                            })
                          }
                        >
                          重跑
                        </Button>
                      )}
                    </div>
                  </div>
                  {run.error && (
                    <p
                      className="mt-1 line-clamp-2 text-xs text-status-danger-fg"
                      title={run.error}
                    >
                      {run.error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </PanelCard>

      <ConfirmDialog
        open={!!triggerTarget}
        onClose={() => setTriggerTarget(null)}
        onConfirm={handleTrigger}
        title="手动执行定时任务"
        type="warning"
        description={`确定立即执行「${triggerTarget?.name}」吗？任务将在当前请求内同步执行，可能耗时较长。`}
        confirmText="确认执行"
        loading={triggering}
      />
      {totpModal}
    </PageStack>
  );
}
