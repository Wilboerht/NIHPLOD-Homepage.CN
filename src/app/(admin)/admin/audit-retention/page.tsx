"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { apiGet, apiPost } from "@/lib/api-client";
import { formatDateTimeSeconds as formatDate } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import {
  Alert,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  StaticTable,
  StatStrip,
  StatusBadge,
} from "@/components/admin";
import { AdminHubTabs } from "@/components/admin/AdminHubTabs";
import { Spinner } from "@/components/ui/Spinner";

interface Bucket {
  stream: "audit" | "sso";
  day: string;
  count: number;
  bytes: number;
  holdsExcluded: number;
  eligible: number;
  archiveVerified: boolean;
  backupVerified: boolean;
}

interface Preview {
  cutoffs: { stream: "audit" | "sso"; cutoff: string }[];
  buckets: Bucket[];
  expectedCount: number;
  expectedBytes: number;
  holdsExcluded: number;
  previewHash: string;
  ready: boolean;
  warnings: string[];
}

interface PreviewResponse {
  preview: Preview;
  enabled: boolean;
  allowLocalOnly: boolean;
  canExecute: boolean;
}

interface RetentionJob {
  id: string;
  requestedByEmail: string | null;
  requestedByRole: string;
  reason: string;
  status: string;
  expectedCount: number;
  deletedCount: number;
  deletedBytes: number;
  holdsExcluded: number;
  error: string | null;
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  progress: { completedBuckets?: string[] } | null;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string;
}

interface LegalHold {
  id: string;
  targetType: string | null;
  targetId: string | null;
  userId: string | null;
  adminId: string | null;
  reason: string;
  createdByEmail: string | null;
  active: boolean;
  createdAt: string;
  releasedAt: string | null;
  expiresAt: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function RetentionContent() {
  const toast = useToast();
  const { role, can } = useAdminPermissions();
  const isOwner = role === "owner" && can("audit:retention:execute");
  const [data, setData] = useState<PreviewResponse | null>(null);
  const [jobs, setJobs] = useState<RetentionJob[]>([]);
  const [holds, setHolds] = useState<LegalHold[]>([]);
  const [loading, setLoading] = useState(true);
  const [executeOpen, setExecuteOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [localOnlyAck, setLocalOnlyAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelTargetJob, setCancelTargetJob] = useState<string | null>(null);
  const [cancelCode, setCancelCode] = useState("");
  const [retryTargetJob, setRetryTargetJob] = useState<string | null>(null);
  const [retryCode, setRetryCode] = useState("");
  const [holdOpen, setHoldOpen] = useState(false);
  const [holdForm, setHoldForm] = useState({
    targetType: "",
    targetId: "",
    userId: "",
    adminId: "",
    reason: "",
    expiresAt: "",
    totpCode: "",
  });
  const [releaseHold, setReleaseHold] = useState<LegalHold | null>(null);
  const [releaseReason, setReleaseReason] = useState("");
  const [releaseCode, setReleaseCode] = useState("");

  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [preview, jobData, holdData] = await Promise.all([
        apiGet<PreviewResponse>("/api/admin/audit-retention/preview"),
        apiGet<{ items: RetentionJob[] }>("/api/admin/audit-retention/jobs"),
        isOwner
          ? apiGet<{ items: LegalHold[] }>("/api/admin/audit-holds")
          : Promise.resolve({ items: [] as LegalHold[] }),
      ]);
      setData(preview);
      setJobs(jobData.items);
      setHolds(holdData.items);
    } catch {
      setLoadError(true);
      toast.error("加载审计保留信息失败");
    } finally {
      setLoading(false);
    }
  }, [isOwner, toast]);

  useEffect(() => {
    deferInEffect(load);
  }, [load]);

  const execute = async () => {
    if (!data) return;
    if (!localOnlyAck) {
      toast.error("请先确认本地归档是唯一副本");
      return;
    }
    setSubmitting(true);
    try {
      await apiPost("/api/admin/audit-retention/execute", {
        reason,
        confirmation,
        totpCode,
        localOnlyAck: true,
        previewHash: data.preview.previewHash,
      });
      toast.success("清理任务已创建，后台 worker 将按调度执行");
      setExecuteOpen(false);
      setReason("");
      setConfirmation("");
      setTotpCode("");
      setLocalOnlyAck(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "创建清理任务失败");
    } finally {
      setSubmitting(false);
    }
  };

  const createHold = async () => {
    setSubmitting(true);
    try {
      await apiPost("/api/admin/audit-holds", {
        targetType: holdForm.targetType || undefined,
        targetId: holdForm.targetId || undefined,
        userId: holdForm.userId || undefined,
        adminId: holdForm.adminId || undefined,
        reason: holdForm.reason,
        expiresAt: holdForm.expiresAt
          ? new Date(`${holdForm.expiresAt}T23:59:59.999+08:00`).toISOString()
          : undefined,
        totpCode: holdForm.totpCode,
      });
      toast.success("法律保留已设置");
      setHoldOpen(false);
      setHoldForm({
        targetType: "",
        targetId: "",
        userId: "",
        adminId: "",
        reason: "",
        expiresAt: "",
        totpCode: "",
      });
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "设置法律保留失败");
    } finally {
      setSubmitting(false);
    }
  };

  const cancelJob = async (id: string) => {
    setSubmitting(true);
    try {
      await apiPost(`/api/admin/audit-retention/jobs/${id}/cancel`, { totpCode: cancelCode });
      toast.success("清理任务已取消");
      setCancelCode("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "取消失败");
    } finally {
      setSubmitting(false);
    }
  };

  const retryJob = async (id: string) => {
    setSubmitting(true);
    try {
      await apiPost(`/api/admin/audit-retention/jobs/${id}/retry`, { totpCode: retryCode });
      toast.success("清理任务已重新排队");
      setRetryCode("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "重试失败");
    } finally {
      setSubmitting(false);
    }
  };

  const release = async () => {
    if (!releaseHold) return;
    setSubmitting(true);
    try {
      await apiPost(`/api/admin/audit-holds/${releaseHold.id}/release`, {
        reason: releaseReason,
        totpCode: releaseCode,
      });
      toast.success("法律保留已解除");
      setReleaseHold(null);
      setReleaseReason("");
      setReleaseCode("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "解除法律保留失败");
    } finally {
      setSubmitting(false);
    }
  };

  const disabledReason = loadError
    ? "加载失败，请先重试"
    : !data
      ? "加载中"
      : !data.enabled
        ? "AUDIT_RETENTION_ENABLED 未开启"
        : !data.allowLocalOnly
          ? "未确认本地唯一副本"
          : data.preview.expectedCount === 0
            ? "当前没有可安全清理的到期数据（未归档/校验失败日期已跳过）"
            : !data.preview.ready
              ? "预览未就绪，请检查警告"
              : !isOwner
                ? "仅 owner 可执行"
                : "";

  return (
    <PageStack>
      <PageHeader
        title="审计保留"
        description="到期清理默认不自动执行；仅 owner 可通过 TOTP 发起，独立 worker 使用 audit_retention 角色执行"
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            onClick={load}
          >
            刷新
          </Button>
        }
      />

      <PanelCard>
        <div className="mb-4 border-b border-line pb-3">
          <AdminHubTabs section="audit" />
        </div>
        <StatStrip
          items={[
            { label: "可删除记录", value: data?.preview.expectedCount ?? 0 },
            { label: "预计释放空间", value: formatBytes(data?.preview.expectedBytes ?? 0) },
            { label: "法律保留排除", value: data?.preview.holdsExcluded ?? 0 },
            {
              label: "清理开关",
              value: (
                <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {data?.enabled ? (
                    <Badge variant="success">已启用</Badge>
                  ) : (
                    <Badge variant="warning">未启用</Badge>
                  )}
                  {data?.allowLocalOnly ? (
                    <Badge variant="danger">本地唯一副本</Badge>
                  ) : (
                    <Badge variant="secondary">未确认本地唯一副本</Badge>
                  )}
                </span>
              ),
            },
          ]}
        />
      </PanelCard>

      <PanelCard
        title="到期预览"
        description="AuditLog 保留 1825 天 / SSO 保留 730 天；当前最早数据尚未到期。"
        action={
          <Button
            variant="danger"
            size="sm"
            leftIcon={<Trash2 className="h-4 w-4" />}
            disabled={Boolean(disabledReason)}
            title={disabledReason || "执行到期清理"}
            onClick={() => setExecuteOpen(true)}
          >
            {isOwner ? "执行到期清理" : "仅 owner 可执行"}
          </Button>
        }
      >
        {data && data.preview.warnings.length > 0 && (
          <Alert tone="warning" density="sm" title="删除前必须处理的警告" className="mt-3">
            <ul className="list-disc space-y-1 pl-5">
              {data.preview.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </Alert>
        )}

        <StaticTable minWidth="760px" ariaLabel="到期清理预览" className="mt-4">
          <thead>
            <tr>
              <th className="py-2 pr-3 font-medium">流</th>
              <th className="py-2 pr-3 font-medium">日期</th>
              <th className="py-2 pr-3 text-right font-medium">条数</th>
              <th className="py-2 pr-3 text-right font-medium">可删</th>
              <th className="py-2 pr-3 text-right font-medium">大小</th>
              <th className="py-2 pr-3 text-center font-medium">归档</th>
              <th className="py-2 pr-3 text-center font-medium">备份</th>
              <th className="py-2 text-right font-medium">Hold 排除</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="py-6">
                  <span className="flex items-center justify-center gap-2 text-sm text-ink-muted">
                    <Spinner size="sm" />
                    加载中...
                  </span>
                </td>
              </tr>
            ) : loadError ? (
              <tr>
                <td colSpan={8} className="py-6">
                  <Alert
                    tone="danger"
                    density="sm"
                    className="mx-auto max-w-md"
                    action={
                      <Button variant="outline" size="sm" onClick={load}>
                        重新加载
                      </Button>
                    }
                  >
                    加载失败，请检查服务状态后重试
                  </Alert>
                </td>
              </tr>
            ) : data && data.preview.buckets.length > 0 ? (
              data.preview.buckets.map((bucket) => (
                <tr key={`${bucket.stream}-${bucket.day}`} className="border-b border-line-subtle">
                  <td className="py-2 pr-3">
                    <Badge variant={bucket.stream === "audit" ? "primary" : "secondary"}>
                      {bucket.stream === "audit" ? "管理审计" : "SSO"}
                    </Badge>
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs">{bucket.day}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{bucket.count}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{bucket.eligible}</td>
                  <td className="py-2 pr-3 text-right text-xs text-ink-muted">
                    {formatBytes(bucket.bytes)}
                  </td>
                  <td className="py-2 pr-3 text-center">
                    <Badge variant={bucket.archiveVerified ? "success" : "danger"}>
                      {bucket.archiveVerified ? "OK" : "缺失"}
                    </Badge>
                  </td>
                  <td className="py-2 pr-3 text-center">
                    <Badge variant={bucket.backupVerified ? "success" : "danger"}>
                      {bucket.backupVerified ? "OK" : "缺失"}
                    </Badge>
                  </td>
                  <td className="py-2 text-right tabular-nums">{bucket.holdsExcluded}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8} className="py-6 text-center text-ink-muted">
                  当前没有到期待删除数据
                </td>
              </tr>
            )}
          </tbody>
        </StaticTable>
      </PanelCard>

      <PanelCard
        title="清理任务"
        action={
          isOwner && (
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Lock className="h-4 w-4" />}
              onClick={() => setHoldOpen(true)}
            >
              设置法律保留
            </Button>
          )
        }
      >
        <StaticTable minWidth="760px" ariaLabel="清理任务" className="mt-3">
          <thead>
            <tr>
              <th className="py-2 pr-3 font-medium">创建时间</th>
              <th className="py-2 pr-3 font-medium">申请人</th>
              <th className="py-2 pr-3 font-medium">原因</th>
              <th className="py-2 pr-3 text-center font-medium">状态</th>
              <th className="py-2 pr-3 text-right font-medium">预计/实际</th>
              <th className="py-2 pr-3 text-right font-medium">完成</th>
              <th className="py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {jobs.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-6 text-center text-ink-muted">
                  暂无清理任务
                </td>
              </tr>
            ) : (
              jobs.map((job) => (
                <tr key={job.id} className="border-b border-line-subtle">
                  <td className="py-2 pr-3 text-xs">{formatDate(job.createdAt)}</td>
                  <td className="py-2 pr-3 text-xs">{job.requestedByEmail ?? "-"}</td>
                  <td className="max-w-[260px] truncate py-2 pr-3 text-xs" title={job.reason}>
                    {job.reason}
                  </td>
                  <td className="py-2 pr-3 text-center">
                    <StatusBadge domain="auditRetentionJob" status={job.status} />
                  </td>
                  <td className="py-2 pr-3 text-right text-xs tabular-nums">
                    {job.expectedCount} / {job.deletedCount}
                  </td>
                  <td className="py-2 pr-3 text-right text-xs">
                    {job.finishedAt ? formatDate(job.finishedAt) : "-"}
                  </td>
                  <td className="py-2 text-right">
                    {isOwner && job.status === "PENDING" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={submitting}
                        onClick={() => setCancelTargetJob(job.id)}
                      >
                        取消
                      </Button>
                    ) : isOwner && job.status === "FAILED" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={submitting}
                        onClick={() => setRetryTargetJob(job.id)}
                      >
                        重试
                      </Button>
                    ) : (
                      "-"
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </StaticTable>
        <div className="mt-4 space-y-2 md:hidden">
          {jobs.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">暂无清理任务</p>
          ) : (
            jobs.map((job) => (
              <div key={job.id} className="rounded-control border border-line p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-ink-muted">{formatDate(job.createdAt)}</span>
                  <StatusBadge domain="auditRetentionJob" status={job.status} />
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-ink-secondary">{job.reason}</p>
                <p className="mt-1 text-xs text-ink-muted">
                  {job.expectedCount} / {job.deletedCount} 条 ·{" "}
                  {job.finishedAt ? formatDate(job.finishedAt) : "未完成"}
                </p>
                <div className="mt-2 flex justify-end gap-2 border-t border-line pt-2">
                  {isOwner && job.status === "PENDING" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={submitting}
                      onClick={() => setCancelTargetJob(job.id)}
                    >
                      取消
                    </Button>
                  )}
                  {isOwner && job.status === "FAILED" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={submitting}
                      onClick={() => setRetryTargetJob(job.id)}
                    >
                      重试
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </PanelCard>

      {isOwner && (
        <PanelCard title="法律保留">
          <div className="mt-3 hidden md:block">
            <StaticTable minWidth="720px" ariaLabel="法律保留">
              <thead>
                <tr>
                  <th className="py-2 pr-3 font-medium">目标</th>
                  <th className="py-2 pr-3 font-medium">原因</th>
                  <th className="py-2 pr-3 font-medium">创建</th>
                  <th className="py-2 pr-3 text-center font-medium">状态</th>
                  <th className="py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {holds.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-ink-muted">
                      暂无法律保留
                    </td>
                  </tr>
                ) : (
                  holds.map((hold) => (
                    <tr key={hold.id} className="border-b border-line-subtle">
                      <td className="py-2 pr-3 text-xs">
                        {hold.targetType
                          ? `${hold.targetType}:${hold.targetId}`
                          : hold.userId
                            ? `user:${hold.userId}`
                            : `admin:${hold.adminId}`}
                      </td>
                      <td className="max-w-[260px] truncate py-2 pr-3 text-xs" title={hold.reason}>
                        {hold.reason}
                      </td>
                      <td className="py-2 pr-3 text-xs">
                        {formatDate(hold.createdAt)}
                        <span className="ml-1 text-ink-muted">{hold.createdByEmail}</span>
                        {hold.expiresAt && (
                          <span className="ml-1 block text-ink-muted">
                            到期：{formatDate(hold.expiresAt)}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-center">
                        <StatusBadge
                          domain="legalHold"
                          status={
                            hold.expiresAt && new Date(hold.expiresAt) <= new Date()
                              ? "EXPIRED"
                              : hold.active
                                ? "ACTIVE"
                                : "RELEASED"
                          }
                        />
                      </td>
                      <td className="py-2 text-right">
                        {hold.active && (
                          <Button variant="ghost" size="sm" onClick={() => setReleaseHold(hold)}>
                            解除
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </StaticTable>
          </div>
          <div className="mt-4 space-y-2 md:hidden">
            {holds.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-muted">暂无法律保留</p>
            ) : (
              holds.map((hold) => {
                const target = hold.targetType
                  ? `${hold.targetType}:${hold.targetId}`
                  : hold.userId
                    ? `user:${hold.userId}`
                    : `admin:${hold.adminId}`;
                const status =
                  hold.expiresAt && new Date(hold.expiresAt) <= new Date()
                    ? "EXPIRED"
                    : hold.active
                      ? "ACTIVE"
                      : "RELEASED";
                return (
                  <div key={hold.id} className="rounded-control border border-line p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="break-all font-mono text-xs">{target}</span>
                      <StatusBadge domain="legalHold" status={status} />
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-ink-secondary">{hold.reason}</p>
                    <p className="mt-1 text-xs text-ink-muted">
                      {formatDate(hold.createdAt)} · {hold.createdByEmail ?? "-"}
                    </p>
                    <div className="mt-2 flex justify-end border-t border-line pt-2">
                      {hold.active && (
                        <Button variant="ghost" size="sm" onClick={() => setReleaseHold(hold)}>
                          解除
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </PanelCard>
      )}

      <Modal
        open={executeOpen}
        onClose={() => setExecuteOpen(false)}
        title="执行审计到期清理"
        size="md"
      >
        <div className="space-y-4">
          <Alert tone="danger" density="sm" title="不可逆操作">
            将删除已归档且超过保留期的审计记录。当前没有异地备份，本地归档是唯一副本。
          </Alert>
          <div className="rounded-control bg-surface-muted p-3 text-sm">
            预计删除 <strong>{data?.preview.expectedCount ?? 0}</strong> 条，释放{" "}
            <strong>{formatBytes(data?.preview.expectedBytes ?? 0)}</strong>；法律保留排除{" "}
            <strong>{data?.preview.holdsExcluded ?? 0}</strong> 条。
          </div>
          <Input
            label="原因（至少 10 字）"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Input
            label="确认短语"
            placeholder="输入：确认删除审计日志"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
          />
          <Input
            label="TOTP 验证码"
            placeholder="6 位动态验证码或备用码"
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value.trim())}
            autoComplete="one-time-code"
          />
          <Checkbox
            checked={localOnlyAck}
            onChange={setLocalOnlyAck}
            label="我确认本地归档是唯一副本，并接受磁盘损坏会丢失数据"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setExecuteOpen(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={submitting}
              disabled={
                reason.trim().length < 10 ||
                confirmation !== "确认删除审计日志" ||
                totpCode.length < 6 ||
                !localOnlyAck
              }
              onClick={() => void execute()}
            >
              确认执行
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={holdOpen} onClose={() => setHoldOpen(false)} title="设置法律保留" size="md">
        <div className="space-y-4">
          <p className="text-xs text-ink-muted">
            至少填写 targetType + targetId、userId、adminId 之一。命中的审计记录不会被到期清理。
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <Input
              label="目标类型"
              placeholder="user / admin / order..."
              value={holdForm.targetType}
              onChange={(e) => setHoldForm({ ...holdForm, targetType: e.target.value })}
            />
            <Input
              label="目标 ID"
              value={holdForm.targetId}
              onChange={(e) => setHoldForm({ ...holdForm, targetId: e.target.value })}
            />
            <Input
              label="用户 ID"
              value={holdForm.userId}
              onChange={(e) => setHoldForm({ ...holdForm, userId: e.target.value })}
            />
            <Input
              label="管理员 ID"
              value={holdForm.adminId}
              onChange={(e) => setHoldForm({ ...holdForm, adminId: e.target.value })}
            />
          </div>
          <Input
            label="原因"
            value={holdForm.reason}
            onChange={(e) => setHoldForm({ ...holdForm, reason: e.target.value })}
          />
          <Input
            label="到期时间（可选，留空表示永久）"
            type="date"
            value={holdForm.expiresAt}
            onChange={(e) => setHoldForm({ ...holdForm, expiresAt: e.target.value })}
          />
          <Input
            label="TOTP 验证码"
            value={holdForm.totpCode}
            onChange={(e) => setHoldForm({ ...holdForm, totpCode: e.target.value.trim() })}
            autoComplete="one-time-code"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setHoldOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              loading={submitting}
              disabled={
                holdForm.reason.trim().length < 5 ||
                holdForm.totpCode.length < 6 ||
                !((holdForm.targetType && holdForm.targetId) || holdForm.userId || holdForm.adminId)
              }
              onClick={() => void createHold()}
            >
              设置
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(releaseHold)}
        onClose={() => setReleaseHold(null)}
        title="解除法律保留"
        size="md"
      >
        <div className="space-y-4">
          <p className="text-xs text-ink-muted">解除后，命中该目标的审计记录将重新参与到期清理。</p>
          <Input
            label="原因"
            value={releaseReason}
            onChange={(e) => setReleaseReason(e.target.value)}
          />
          <Input
            label="TOTP 验证码"
            value={releaseCode}
            onChange={(e) => setReleaseCode(e.target.value.trim())}
            autoComplete="one-time-code"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setReleaseHold(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={submitting}
              disabled={releaseReason.trim().length < 5 || releaseCode.length < 6}
              onClick={() => void release()}
            >
              解除
            </Button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!cancelTargetJob}
        onClose={() => setCancelTargetJob(null)}
        onConfirm={async () => {
          const id = cancelTargetJob;
          setCancelTargetJob(null);
          if (id) await cancelJob(id);
        }}
        type="danger"
        title="取消清理任务"
        description="取消后该清理任务不会再执行；如需清理需重新预览并提交。确定取消吗？"
        confirmText="确认取消"
        loading={submitting}
        confirmDisabled={cancelCode.length < 6}
      >
        <Input
          label="TOTP 验证码"
          placeholder="6 位动态验证码或备用码"
          value={cancelCode}
          onChange={(e) => setCancelCode(e.target.value.trim())}
          autoComplete="one-time-code"
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={!!retryTargetJob}
        onClose={() => setRetryTargetJob(null)}
        onConfirm={async () => {
          const id = retryTargetJob;
          setRetryTargetJob(null);
          if (id) await retryJob(id);
        }}
        title="重试清理任务"
        description="仅允许重试已失败且未过期的任务；重试会从上次进度继续。"
        type="warning"
        confirmText="确认重试"
        loading={submitting}
        confirmDisabled={retryCode.length < 6}
      >
        <Input
          label="TOTP 验证码"
          placeholder="6 位动态验证码或备用码"
          value={retryCode}
          onChange={(e) => setRetryCode(e.target.value.trim())}
          autoComplete="one-time-code"
        />
      </ConfirmDialog>
    </PageStack>
  );
}

export default function AuditRetentionPage() {
  return (
    <RequirePermission permission="audit:retention:read">
      <RetentionContent />
    </RequirePermission>
  );
}
