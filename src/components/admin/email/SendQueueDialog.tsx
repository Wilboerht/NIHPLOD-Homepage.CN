"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiGet, apiPost } from "@/lib/api-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import type { EmailSendJobItem, EmailStepUpRunner } from "./types";

const STATUS_META: Record<
  EmailSendJobItem["status"],
  { label: string; variant: "secondary" | "info" | "success" | "danger" }
> = {
  PENDING: { label: "排队中", variant: "secondary" },
  PROCESSING: { label: "发送中", variant: "info" },
  SENT: { label: "已发送", variant: "success" },
  PARTIAL: { label: "部分送达", variant: "danger" },
  SENT_UNPERSISTED: { label: "已发送/留档失败", variant: "danger" },
  FAILED: { label: "失败", variant: "danger" },
};

export function SendQueueDialog({
  open,
  onClose,
  canRetry,
  withStepUp = async (action) => action(),
}: {
  open: boolean;
  onClose: () => void;
  canRetry: boolean;
  withStepUp?: EmailStepUpRunner;
}) {
  const toast = useToast();
  const [items, setItems] = useState<EmailSendJobItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ items: EmailSendJobItem[] }>("/api/admin/email/send/jobs", {
        limit: 30,
      });
      setItems(data.items);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "发送队列加载失败");
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const refresh = async () => {
      if (cancelled) return;
      setLoading(true);
      try {
        const data = await apiGet<{ items: EmailSendJobItem[] }>("/api/admin/email/send/jobs", {
          limit: 30,
        });
        if (!cancelled) setItems(data.items);
      } catch {
        // 轮询失败保持上一次结果，避免周期性打扰
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 8000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, toast]);

  const retry = async (job: EmailSendJobItem) => {
    if (retryingId) return;
    setRetryingId(job.id);
    try {
      const retried = await withStepUp(() => apiPost(`/api/admin/email/send/jobs/${job.id}/retry`));
      if (retried === null) return;
      toast.success(
        job.status === "PARTIAL"
          ? "已加入拒绝收件人补发队列"
          : job.status === "SENT_UNPERSISTED"
            ? "本地留档已修复"
            : "已重新加入发送队列"
      );
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "重试失败");
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="发送队列"
      size="lg"
      mobileFullScreen
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-ink-muted">每 8 秒自动刷新，仅保留最近 30 条</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={() => void load()}
              loading={loading}
            >
              刷新
            </Button>
            <Button type="button" size="sm" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      }
    >
      {loading && items.length === 0 ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : items.length === 0 ? (
        <Empty title="暂无发送任务" description="带附件的邮件会进入这里，由后台发送。" />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((job) => {
            const status = STATUS_META[job.status] ?? STATUS_META.PENDING;
            return (
              <li key={job.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate text-sm font-medium text-ink">{job.subject}</p>
                    <p className="text-xs text-ink-muted">
                      {job.account.displayName
                        ? `${job.account.displayName} <${job.account.address}>`
                        : job.account.address}
                      <span className="mx-1.5">·</span>
                      {formatRelativeTime(job.createdAt)}
                      {job.finishedAt ? (
                        <>
                          <span className="mx-1.5">·</span>
                          {formatDateTime(job.finishedAt)}
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {job.attachmentCount > 0 && (
                      <Badge variant="secondary">{job.attachmentCount} 个附件</Badge>
                    )}
                    {job.hasDangerousAttachment && <Badge variant="danger">含可执行附件</Badge>}
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-ink-muted">
                    第 {job.attempts}/{job.maxAttempts} 次
                    {(job.status === "FAILED" ||
                      job.status === "PARTIAL" ||
                      job.status === "SENT_UNPERSISTED") &&
                    job.lastError
                      ? ` · ${job.lastError.slice(0, 180)}`
                      : ""}
                  </p>
                  {canRetry &&
                    (job.status === "FAILED" ||
                      job.status === "PARTIAL" ||
                      job.status === "SENT_UNPERSISTED") && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                        loading={retryingId === job.id}
                        onClick={() => void retry(job)}
                      >
                        {job.status === "PARTIAL"
                          ? "补发拒绝收件人"
                          : job.status === "SENT_UNPERSISTED"
                            ? "修复留档"
                            : "重试"}
                      </Button>
                    )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
