"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { Check, Copy, ImageIcon, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Empty } from "@/components/ui/Empty";
import { Skeleton } from "@/components/ui/Skeleton";
import { Pagination } from "@/components/ui/Pagination";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { AdminSearchInput } from "@/components/admin/AdminSearchInput";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet, ApiError } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MediaItem {
  id: string;
  url: string;
  filename: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  usageCount: number;
}

const PAGE_SIZE = 24;

function formatSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MediaLibraryDialog({
  open,
  onClose,
  canWrite = false,
  mode = "manage",
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  canWrite?: boolean;
  mode?: "manage" | "pick";
  onPick?: (item: { url: string; filename: string | null }) => void;
}) {
  const { success, error: showError } = useToast();
  const { can } = useAdminPermissions();
  const { requireTotp, totpModal } = useTotpConfirm();
  const canDelete = can("articles:delete");
  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MediaItem | null>(null);

  const load = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      try {
        const data = await apiGet<{ items: MediaItem[]; pagination: { total: number } }>(
          "/api/admin/media",
          {
            page: targetPage,
            pageSize: PAGE_SIZE,
            search: search || undefined,
            unused: unusedOnly ? "1" : undefined,
          }
        );
        setItems(data.items ?? []);
        setTotal(data.pagination.total);
      } catch (error) {
        showError(error instanceof Error ? error.message : "加载媒体库失败");
      } finally {
        setLoading(false);
      }
    },
    [page, search, showError, unusedOnly]
  );

  useEffect(() => {
    if (!open) return;
    deferInEffect(() => load(page));
  }, [load, open, page]);

  const handleClose = () => {
    setPage(1);
    setSearch("");
    setUnusedOnly(false);
    onClose();
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      success("图片地址已复制");
    } catch {
      showError("复制失败，请手动复制");
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeletingId(deleteTarget.id);
    try {
      const remove = () => apiDelete(`/api/admin/media/${deleteTarget.id}`);
      try {
        await remove();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await remove();
      }
      success("媒体文件已删除");
      setDeleteTarget(null);
      await load(page);
    } catch (error) {
      showError(error instanceof Error ? error.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={handleClose}
        title={mode === "pick" ? "从媒体库选择" : "品牌动态媒体库"}
        description="统一管理文章上传的图片；未被任何文章引用且超过 7 天的文件会被定时清理。"
        size="xl"
        footer={
          <Button variant="outline" onClick={handleClose}>
            关闭
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <AdminSearchInput
              value={search}
              onCommit={(next) => {
                setSearch(next);
                setPage(1);
              }}
              ariaLabel="搜索媒体"
              placeholder="搜索文件名或地址…"
              className="min-w-[200px] flex-1"
            />
            <Button
              size="sm"
              variant={unusedOnly ? "warning-outline" : "outline"}
              onClick={() => {
                setUnusedOnly((value) => !value);
                setPage(1);
              }}
            >
              仅未使用
            </Button>
          </div>

          {loading ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, index) => (
                <Skeleton key={index} className="h-48 rounded-control" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <Empty
              icon={<ImageIcon className="h-6 w-6" />}
              title="暂无媒体文件"
              description="在文章编辑器中上传图片后会自动出现在这里。"
            />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="group flex flex-col overflow-hidden rounded-control border border-line bg-surface"
                >
                  <div className="relative aspect-[4/3] bg-surface-muted">
                    <Image
                      src={item.url}
                      alt={item.filename || "媒体图片"}
                      fill
                      className="object-cover"
                      sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
                    />
                    <Badge
                      size="sm"
                      variant={item.usageCount > 0 ? "secondary" : "warning"}
                      className="absolute left-1.5 top-1.5"
                    >
                      {item.usageCount > 0 ? `引用 ${item.usageCount} 处` : "未使用"}
                    </Badge>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col gap-1 p-2.5">
                    <p
                      className="truncate text-xs font-medium text-ink"
                      title={item.filename ?? item.url}
                    >
                      {item.filename || item.url}
                    </p>
                    <p className="text-xs text-ink-muted">
                      {item.width && item.height ? `${item.width}×${item.height} · ` : ""}
                      {formatSize(item.sizeBytes)} · {formatDate(item.createdAt)}
                    </p>
                    <div className="mt-auto flex items-center justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        leftIcon={<Copy className="h-3.5 w-3.5" />}
                        onClick={() => void copyUrl(item.url)}
                      >
                        复制
                      </Button>
                      {mode === "pick" && onPick && (
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Check className="h-3.5 w-3.5" />}
                          onClick={() => {
                            onPick({ url: item.url, filename: item.filename });
                            handleClose();
                          }}
                        >
                          选择
                        </Button>
                      )}
                      {mode === "manage" && canWrite && canDelete && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className={cn(item.usageCount > 0 && "text-ink-muted")}
                          leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                          disabled={item.usageCount > 0}
                          title={item.usageCount > 0 ? "仍被文章引用，无法删除" : "删除"}
                          onClick={() => setDeleteTarget(item)}
                        >
                          删除
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {total > PAGE_SIZE && (
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              onChange={setPage}
              className="justify-center"
            />
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="删除媒体文件"
        description={`确定删除「${deleteTarget?.filename ?? deleteTarget?.url ?? ""}」吗？文件从存储中删除后不可恢复。`}
        confirmText="删除"
        type="danger"
        loading={deletingId !== null}
      />
      {totpModal}
    </>
  );
}
