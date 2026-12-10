"use client";

import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Paperclip } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { apiGet } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EmailThreadItem } from "./types";

interface ThreadResponse {
  threadId: string | null;
  accountAddress: string;
  items: EmailThreadItem[];
}

export function ThreadDialog({
  open,
  messageId,
  onClose,
  onSelect,
}: {
  open: boolean;
  messageId: string | null;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const [data, setData] = useState<ThreadResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !messageId) return;
    let cancelled = false;
    deferInEffect(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      setData(null);
      apiGet<ThreadResponse>(`/api/admin/email/messages/${messageId}/thread`)
        .then((result) => {
          if (!cancelled) setData(result);
        })
        .catch((reason: unknown) => {
          if (!cancelled) {
            setError(reason instanceof Error ? reason.message : "会话加载失败");
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [open, messageId]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="邮件会话"
      size="lg"
      mobileFullScreen
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-ink-muted">
            {data ? `${data.accountAddress} · 共 ${data.items.length} 封` : " "}
          </span>
          <Button type="button" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : error ? (
        <Empty title="会话加载失败" description={error} />
      ) : !data || data.items.length === 0 ? (
        <Empty title="没有更多会话邮件" />
      ) : (
        <ul className="space-y-2">
          {data.items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onClose();
                }}
                className={cn(
                  "w-full rounded-control border p-3 text-left transition-colors",
                  item.isCurrent
                    ? "border-brand-primary/40 bg-brand-primary/5"
                    : "border-line hover:bg-surface-muted"
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <p className="flex items-center gap-1.5 truncate text-sm font-medium text-ink">
                      {item.isOutbound ? (
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                      ) : (
                        <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                      )}
                      <span className="truncate">{item.subject}</span>
                    </p>
                    <p className="truncate text-xs text-ink-muted">
                      {item.fromName ? `${item.fromName} <${item.fromAddress}>` : item.fromAddress}
                      <span className="mx-1.5">·</span>
                      {formatDateTime(item.receivedAt)}
                    </p>
                    {item.snippet && (
                      <p className="line-clamp-2 text-xs text-ink-secondary">{item.snippet}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.attachmentCount > 0 && (
                      <Badge variant="secondary">
                        <Paperclip className="h-3 w-3" />
                        {item.attachmentCount}
                      </Badge>
                    )}
                    {item.isCurrent && <Badge variant="primary">当前</Badge>}
                    {!item.isRead && <Badge variant="warning">未读</Badge>}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
