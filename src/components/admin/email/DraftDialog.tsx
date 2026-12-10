"use client";

import { useCallback, useEffect, useState } from "react";
import { PenLine, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { formatRelativeTime } from "@/lib/format";
import type { EmailDraftItem } from "./types";

export function DraftDialog({
  open,
  onClose,
  onOpenDraft,
}: {
  open: boolean;
  onClose: () => void;
  onOpenDraft: (draft: EmailDraftItem) => void;
}) {
  const toast = useToast();
  const [items, setItems] = useState<EmailDraftItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ items: EmailDraftItem[] }>("/api/admin/email/drafts");
      setItems(data.items);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "草稿加载失败");
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    deferInEffect(() => {
      setLoading(true);
      setItems([]);
      void load().finally(() => setLoading(false));
    });
  }, [open, load]);

  const remove = async (draft: EmailDraftItem) => {
    if (deletingId || !window.confirm("确定删除这封草稿？")) return;
    setDeletingId(draft.id);
    try {
      await apiDelete(`/api/admin/email/drafts/${draft.id}`);
      toast.success("草稿已删除");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="草稿箱"
      size="lg"
      mobileFullScreen
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-ink-muted">草稿仅自己可见，发送成功后自动删除</span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={loading}
              onClick={() => void load()}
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
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : items.length === 0 ? (
        <Empty title="暂无草稿" description="在写信窗口点击「存草稿」即可保存。" />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((draft) => (
            <li
              key={draft.id}
              className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => {
                  onOpenDraft(draft);
                  onClose();
                }}
              >
                <p className="truncate text-sm font-medium text-ink">
                  {draft.subject.trim() || "（无主题）"}
                </p>
                <p className="mt-1 truncate text-xs text-ink-muted">
                  {draft.accountAddress}
                  {draft.to.length > 0 ? ` · 收件：${draft.to.join(", ")}` : ""}
                  {draft.attachments.length > 0 ? ` · 附件 ${draft.attachments.length}` : ""}
                  <span className="mx-1.5">·</span>
                  {formatRelativeTime(draft.updatedAt)}
                </p>
              </button>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  leftIcon={<PenLine className="h-4 w-4" />}
                  onClick={() => {
                    onOpenDraft(draft);
                    onClose();
                  }}
                >
                  继续写
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  leftIcon={<Trash2 className="h-4 w-4" />}
                  loading={deletingId === draft.id}
                  onClick={() => void remove(draft)}
                >
                  删除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
