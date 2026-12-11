"use client";

import { useEffect, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Empty } from "@/components/ui/Empty";
import { Skeleton } from "@/components/ui/Skeleton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { apiGet, apiPost } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { cn } from "@/lib/utils";

interface RevisionItem {
  id: string;
  reason: string;
  title: string;
  slug: string;
  published: boolean;
  publishedAt: string | null;
  editorName: string | null;
  createdAt: string;
}

const REASON_LABELS: Record<string, string> = {
  create: "创建",
  update: "编辑前快照",
  delete: "删除前快照",
  restore: "恢复前快照",
};

function revisionStatus(item: RevisionItem): {
  label: string;
  variant: "default" | "success" | "warning";
} {
  if (!item.published) return { label: "草稿", variant: "default" };
  if (item.publishedAt && new Date(item.publishedAt).getTime() > Date.now()) {
    return { label: "定时", variant: "warning" };
  }
  return { label: "已发布", variant: "success" };
}

export function RevisionDialog({
  open,
  articleId,
  onClose,
  onRestored,
}: {
  open: boolean;
  articleId: string;
  onClose: () => void;
  onRestored: () => void;
}) {
  const { success, error: showError } = useToast();
  const [items, setItems] = useState<RevisionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [pending, setPending] = useState<RevisionItem | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    deferInEffect(async () => {
      if (cancelled) return;
      setLoading(true);
      try {
        const data = await apiGet<{ items: RevisionItem[] }>(
          `/api/admin/articles/${articleId}/revisions`,
          { pageSize: 50 }
        );
        if (!cancelled) setItems(data.items ?? []);
      } catch (error) {
        if (!cancelled) {
          showError(error instanceof Error ? error.message : "加载版本历史失败");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [articleId, open, showError]);

  const restore = async (item: RevisionItem) => {
    if (restoringId) return;
    setRestoringId(item.id);
    try {
      await apiPost(`/api/admin/articles/${articleId}/revisions`, {
        revisionId: item.id,
      });
      success("版本已恢复");
      setPending(null);
      onClose();
      onRestored();
    } catch (error) {
      showError(error instanceof Error ? error.message : "恢复版本失败");
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="版本历史"
        description="每次保存、删除或恢复前都会保留快照；最多保留最近 50 个版本。"
        size="lg"
        footer={
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        }
      >
        {loading ? (
          <div className="space-y-2 py-2">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-16 w-full rounded-control" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <Empty
            icon={<History className="h-6 w-6" />}
            title="暂无历史版本"
            description="首次保存后，这里会出现可恢复的版本。"
          />
        ) : (
          <ul className="max-h-[60vh] space-y-2 overflow-y-auto py-1">
            {items.map((item) => {
              const status = revisionStatus(item);
              return (
                <li
                  key={item.id}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-3 rounded-control border border-line px-3 py-2.5",
                    "hover:bg-surface-subtle"
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-ink">
                        {item.title || "（无标题）"}
                      </span>
                      <Badge size="sm" variant={status.variant}>
                        {status.label}
                      </Badge>
                      <Badge size="sm" variant="secondary">
                        {REASON_LABELS[item.reason] ?? item.reason}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      {formatDateTime(item.createdAt)} · {item.editorName || "管理员"} · /
                      {item.slug}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<RotateCcw className="h-4 w-4" />}
                    loading={restoringId === item.id}
                    disabled={restoringId !== null}
                    onClick={() => setPending(item)}
                  >
                    恢复
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </Modal>

      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={() => (pending ? restore(pending) : undefined)}
        title="恢复此版本？"
        description={`将用 ${pending ? formatDateTime(pending.createdAt) : ""} 的快照覆盖当前内容（包括发布/定时状态），当前内容会先保存为一个新版本。`}
        confirmText="恢复版本"
        type="warning"
        loading={restoringId !== null}
      />
    </>
  );
}
