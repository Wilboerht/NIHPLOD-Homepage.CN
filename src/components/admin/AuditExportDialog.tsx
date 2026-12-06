"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileJson } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { ApiError, apiGet, apiPost } from "@/lib/api-client";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";
import { downloadFromUrl } from "@/lib/client-download";
import { Alert } from "./Alert";

interface ExportJob {
  id: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "EXPIRED";
  format: "csv" | "jsonl";
  processedRows: number;
  totalRows: number;
  sha256: string | null;
  error: string | null;
  expiresAt: string | null;
  createdAt?: string;
}

export function AuditExportDialog({
  open,
  onClose,
  filters,
}: {
  open: boolean;
  onClose: () => void;
  filters: Record<string, string | number | boolean | undefined>;
}) {
  const toast = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const [format, setFormat] = useState<"csv" | "jsonl">("csv");
  const [creating, setCreating] = useState(false);
  const [job, setJob] = useState<ExportJob | null>(null);
  const [history, setHistory] = useState<ExportJob[]>([]);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollFailuresRef = useRef(0);
  // 轮询序号：关闭/重开时递增，使在途请求的响应失效
  const pollSeqRef = useRef(0);
  const pollInFlightRef = useRef(false);

  const loadHistory = useCallback(async () => {
    try {
      const data = await apiGet<{ items: ExportJob[] }>("/api/admin/audit-logs/exports");
      setHistory(data.items);
    } catch {
      // 历史加载失败不阻断当前导出
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    // 延迟到当前渲染提交后执行，避免 effect 内同步 setState 触发级联渲染。
    const timer = window.setTimeout(() => void loadHistory(), 0);
    return () => window.clearTimeout(timer);
  }, [open, loadHistory]);

  const stopPolling = useCallback(() => {
    pollSeqRef.current += 1;
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  // 弹窗被外部关闭时同样停止轮询（handleClose 已覆盖用户主动关闭）
  useEffect(() => {
    if (!open) stopPolling();
  }, [open, stopPolling]);

  const handleClose = useCallback(() => {
    if (creating) return;
    stopPolling();
    setJob(null);
    onClose();
  }, [creating, stopPolling, onClose]);

  const createJob = async () => {
    setCreating(true);
    try {
      stopPolling();
      setJob(null);
      const payload = { stream: "audit", format, filters, reason: "后台审计导出" };
      let created: { id: string };
      try {
        created = await apiPost<{ id: string }>("/api/admin/audit-logs/exports", payload);
      } catch (error) {
        if (isTotpRequired(error)) {
          const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
          if (!verified) {
            // 取消二次验证即取消导出操作，关闭导出配置弹窗，避免残留操作界面。
            setCreating(false);
            stopPolling();
            setJob(null);
            onClose();
            return;
          }
          created = await apiPost<{ id: string }>("/api/admin/audit-logs/exports", payload);
        } else {
          throw error;
        }
      }
      toast.success("导出任务已创建");
      setJob({
        id: created.id,
        status: "QUEUED",
        format,
        processedRows: 0,
        totalRows: 0,
        sha256: null,
        error: null,
        expiresAt: null,
      });
      stopPolling();
      pollFailuresRef.current = 0;
      pollRef.current = setInterval(async () => {
        // 标签页隐藏或上一次查询未返回时跳过本轮，避免请求堆积
        if (document.visibilityState !== "visible") return;
        if (pollInFlightRef.current) return;
        const seq = pollSeqRef.current;
        pollInFlightRef.current = true;
        try {
          const data = await apiGet<ExportJob>(`/api/admin/audit-logs/exports/${created.id}`);
          if (seq !== pollSeqRef.current) return;
          pollFailuresRef.current = 0;
          setJob(data);
          if (
            data.status === "SUCCEEDED" ||
            data.status === "FAILED" ||
            data.status === "EXPIRED"
          ) {
            stopPolling();
            void loadHistory();
          }
        } catch {
          if (seq !== pollSeqRef.current) return;
          // 单次网络抖动不应让任务永久卡在 QUEUED/RUNNING；
          // 连续失败 5 次才停止轮询并提示用户可从历史列表继续下载。
          pollFailuresRef.current += 1;
          if (pollFailuresRef.current >= 5) {
            stopPolling();
            toast.error("导出状态查询连续失败，请稍后从历史任务中查看结果");
            void loadHistory();
          }
        } finally {
          pollInFlightRef.current = false;
        }
      }, 4000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "创建导出任务失败");
    } finally {
      setCreating(false);
    }
  };

  const download = async (target: ExportJob | null = job) => {
    if (!target) return;
    const run = () =>
      downloadFromUrl(
        `/api/admin/audit-logs/exports/${target.id}/download`,
        `audit-export-${target.id}.${target.format}`
      );
    try {
      await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (isTotpRequired(error) || message.includes("二次验证") || message.includes("TOTP")) {
        const verified = await requireTotp("TOTP_REQUIRED");
        if (!verified) return;
        try {
          await run();
        } catch (retryError) {
          toast.error(retryError instanceof Error ? retryError.message : "下载失败");
        }
        return;
      }
      toast.error(message || "下载失败");
    }
  };

  return (
    <>
      <Modal open={open} onClose={handleClose} title="导出审计日志" size="md">
        <div className="space-y-4">
          <Alert tone="warning" density="sm" icon={null} role="status">
            导出会生成独立文件，创建和下载都需要二次验证。文件 24 小时后失效。
          </Alert>
          <Select
            label="格式"
            value={format}
            onChange={(e) => setFormat(e.target.value as "csv" | "jsonl")}
            options={[
              { value: "csv", label: "CSV（Excel 可直接打开）" },
              { value: "jsonl", label: "JSONL（供 SIEM/脚本处理）" },
            ]}
          />
          {job ? (
            <div className="space-y-2 rounded-control border border-line bg-surface-subtle p-3 text-sm">
              <div className="flex items-center gap-2">
                {job.status === "SUCCEEDED" ? (
                  <FileJson className="h-4 w-4 text-status-success-fg" />
                ) : job.status === "FAILED" || job.status === "EXPIRED" ? (
                  <FileJson className="h-4 w-4 text-status-danger-fg" />
                ) : (
                  <Spinner size="sm" />
                )}
                <span>
                  状态：{job.status}
                  {job.status === "RUNNING" && `（${job.processedRows}/${job.totalRows}）`}
                </span>
              </div>
              {job.sha256 && (
                <p className="break-all font-mono text-xs text-ink-muted">sha256: {job.sha256}</p>
              )}
              {job.error && <p className="text-xs text-status-danger-fg">{job.error}</p>}
              {job.status === "SUCCEEDED" && (
                <Button
                  size="sm"
                  leftIcon={<Download className="h-4 w-4" />}
                  onClick={() => void download()}
                >
                  下载文件
                </Button>
              )}
            </div>
          ) : null}

          {history.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-ink-secondary">历史导出任务</p>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-control border border-line">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 border-b border-line-subtle px-3 py-2 text-xs last:border-b-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-ink-secondary">
                        {item.createdAt
                          ? new Date(item.createdAt).toLocaleString("zh-CN")
                          : item.id}
                        <span className="ml-2 text-ink-muted">{item.format}</span>
                      </p>
                      <p className="text-ink-muted">
                        {item.status}
                        {item.status === "RUNNING" && `（${item.processedRows}/${item.totalRows}）`}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={item.status !== "SUCCEEDED"}
                      onClick={() => void download(item)}
                    >
                      下载
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handleClose}>
              关闭
            </Button>
            <Button
              size="sm"
              loading={creating}
              disabled={Boolean(job && job.status !== "FAILED" && job.status !== "EXPIRED")}
              onClick={() => void createJob()}
            >
              {job ? "重新创建" : "创建导出任务"}
            </Button>
          </div>
        </div>
      </Modal>
      {totpModal}
    </>
  );
}
