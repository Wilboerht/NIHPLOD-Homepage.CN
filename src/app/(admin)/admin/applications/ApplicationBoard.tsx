"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { ErrorState, InlineError } from "@/components/admin/ErrorState";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/components/ui/Toast";
import { apiPatch, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";

const STAGE_LABELS: Record<string, string> = {
  pending: "待处理",
  reviewed: "初筛通过",
  interview_scheduled: "待面试",
  interviewed: "已面试",
  offer: "Offer",
  hired: "已录用",
  rejected: "已拒绝",
  withdrawn: "已放弃",
};

interface BoardCard {
  id: string;
  name: string;
  phone: string;
  status: string;
  rating: number | null;
  tags: string[];
  updatedAt: string;
  job: { id: string; title: string };
  folder: { id: string; name: string } | null;
  nextInterviewAt: string | null;
  nextInterviewMode: string | null;
}

interface BoardColumn {
  status: string;
  count: number;
  items: BoardCard[];
}

export function ApplicationBoard({
  filters,
  canWrite,
  onOpen,
  onChanged,
  reloadKey,
}: {
  filters: Record<string, string | undefined>;
  canWrite: boolean;
  onOpen: (id: string) => void;
  onChanged: () => void | Promise<void>;
  reloadKey: number;
}) {
  const toast = useToast();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const {
    data,
    loading,
    error,
    refresh: load,
  } = useAdminListQuery<{ columns: BoardColumn[] }>({
    path: "/api/admin/applications/board",
    params: filters,
    fallbackErrorMessage: "加载招聘看板失败",
  });
  const columns = useMemo(() => (Array.isArray(data?.columns) ? data.columns : []), [data]);
  const previousReloadKeyRef = useRef(reloadKey);

  useEffect(() => {
    if (previousReloadKeyRef.current === reloadKey) return;
    previousReloadKeyRef.current = reloadKey;
    deferInEffect(load);
  }, [load, reloadKey]);

  const moveCard = async (card: BoardCard, targetStatus: string) => {
    if (!canWrite || card.status === targetStatus || movingId) return;
    setMovingId(card.id);
    try {
      await apiPatch(`/api/admin/applications/${card.id}`, {
        status: targetStatus,
        expectedStatus: card.status,
        expectedUpdatedAt: card.updatedAt,
      });
      toast.success(`已移动到「${STAGE_LABELS[targetStatus] ?? targetStatus}」`);
      await onChanged();
    } catch (err) {
      toast.error(
        err instanceof ApiError && err.code === "STATUS_CONFLICT"
          ? "候选人状态已被其他管理员更新，已刷新看板"
          : err instanceof Error
            ? err.message
            : "移动失败"
      );
      await onChanged();
    } finally {
      setMovingId(null);
      setDraggingId(null);
    }
  };

  if (loading && columns.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-muted">
        <Spinner size="sm" />
        加载招聘看板...
      </div>
    );
  }
  if (error && columns.length === 0) {
    return (
      <ErrorState
        title="招聘看板加载失败"
        description={error}
        action={
          <Button variant="outline" size="sm" onClick={() => void load()}>
            重新加载
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <InlineError message={error} onRetry={() => void load()} />}
      <div
        aria-busy={loading}
        className="scrollbar-hide -mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0"
      >
        {columns.map((column) => (
          <section
            key={column.status}
            className="flex w-72 shrink-0 snap-start flex-col rounded-card border border-line bg-surface-subtle"
            onDragOver={(event) => {
              if (canWrite) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              const cardId = event.dataTransfer.getData("text/plain");
              const card = columns.flatMap((item) => item.items).find((item) => item.id === cardId);
              if (card) void moveCard(card, column.status);
            }}
          >
            <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
              <h3 className="text-sm font-medium text-ink">
                {STAGE_LABELS[column.status] ?? column.status}
              </h3>
              <span className="rounded-full bg-surface-hover px-2 py-0.5 text-xs tabular-nums text-ink-muted">
                {column.count}
              </span>
            </header>
            <div className="flex flex-1 flex-col gap-2 p-2">
              {column.items.length === 0 ? (
                <p className="py-6 text-center text-xs text-ink-muted">暂无候选人</p>
              ) : (
                column.items.map((card) => (
                  <article
                    key={card.id}
                    draggable={canWrite && movingId !== card.id}
                    onDragStart={(event) => {
                      setDraggingId(card.id);
                      event.dataTransfer.setData("text/plain", card.id);
                      event.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => setDraggingId(null)}
                    className={`rounded-card border bg-surface p-3 shadow-hairline transition-opacity ${
                      draggingId === card.id ? "opacity-50" : ""
                    } ${movingId === card.id ? "pointer-events-none opacity-60" : ""} border-line`}
                  >
                    <div className="flex items-start gap-2">
                      {canWrite && (
                        <GripVertical
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-grab text-ink-faint"
                          aria-hidden="true"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => onOpen(card.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-ink">{card.name}</span>
                          {card.rating ? (
                            <span
                              className="text-xs text-status-warning-fg"
                              aria-label={`${card.rating} 星`}
                            >
                              {"★".repeat(card.rating)}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-ink-muted">{card.job.title}</p>
                        <p className="mt-0.5 truncate text-xs text-ink-muted">{card.phone}</p>
                        {card.tags.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {card.tags.slice(0, 3).map((tag) => (
                              <Badge key={tag} variant="secondary" className="text-xs">
                                {tag}
                              </Badge>
                            ))}
                          </div>
                        )}
                        {card.nextInterviewAt && (
                          <p className="mt-1.5 text-xs text-brand-primary">
                            面试 {formatDateTime(card.nextInterviewAt)}
                          </p>
                        )}
                        <p className="mt-1 text-xs text-ink-muted">
                          更新 {formatDateTime(card.updatedAt)}
                        </p>
                      </button>
                    </div>
                  </article>
                ))
              )}
              {column.count > column.items.length && (
                <p className="pb-1 text-center text-xs text-ink-muted">
                  仅显示前 {column.items.length} 条，请在列表中查看全部
                </p>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
