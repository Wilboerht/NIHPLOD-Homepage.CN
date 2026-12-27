"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Edit, Eye, EyeOff, Images, Plus, RotateCcw, ScanEye, Trash2 } from "lucide-react";
import {
  AdminSearchInput,
  DataTable,
  ErrorState,
  IconButton,
  ListToolbar,
  PageHeader,
  PageStack,
  RequirePermission,
  SegmentedControl,
  type Column,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { MediaLibraryDialog } from "@/components/admin/MediaLibraryDialog";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import { formatDate, formatDateTime } from "@/lib/format";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";

interface ArticleRow {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  published: boolean;
  publishedAt: string | null;
  deletedAt: string | null;
  featured: boolean;
  updatedAt: string;
  collections: { slug: string; title: string }[];
}

interface ArticlesListResponse {
  items: ArticleRow[];
  pagination: { total: number };
}

const EMPTY_ARTICLES: ArticleRow[] = [];

type ArticleStatus = "published" | "scheduled" | "draft" | "deleted";

function articleStatus(article: ArticleRow): ArticleStatus {
  if (article.deletedAt) return "deleted";
  if (!article.published) return "draft";
  if (article.publishedAt && new Date(article.publishedAt).getTime() > Date.now()) {
    return "scheduled";
  }
  return "published";
}

function statusMeta(status: ArticleStatus): {
  label: string;
  variant: "default" | "success" | "warning" | "danger";
} {
  switch (status) {
    case "published":
      return { label: "已发布", variant: "success" };
    case "scheduled":
      return { label: "已定时", variant: "warning" };
    case "deleted":
      return { label: "已删除", variant: "danger" };
    default:
      return { label: "草稿", variant: "default" };
  }
}

interface TopicOption {
  id: string;
  slug: string;
  title: string;
}

const STATUS_TABS = [
  { value: "all", label: "全部" },
  { value: "published", label: "已发布" },
  { value: "scheduled", label: "定时" },
  { value: "draft", label: "草稿" },
  { value: "deleted", label: "回收站" },
] as const;

export default function AdminArticlesPage() {
  return (
    <RequirePermission permission="articles:read">
      <AdminArticlesContent />
    </RequirePermission>
  );
}

function AdminArticlesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { can } = useAdminPermissions();
  const canWrite = can("articles:write");
  const canDelete = can("articles:delete");

  const [topics, setTopics] = useState<TopicOption[]>([]);
  const [topicsError, setTopicsError] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<ArticleRow | null>(null);
  const [purgeReason, setPurgeReason] = useState("");
  const [purging, setPurging] = useState(false);

  const pageParam = Number(searchParams.get("page"));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const pageSizeParam = Number(searchParams.get("pageSize"));
  const pageSize =
    Number.isFinite(pageSizeParam) && pageSizeParam >= 1
      ? Math.min(100, Math.floor(pageSizeParam))
      : 10;
  const statusFilter = searchParams.get("status") || "all";
  const recycleMode = statusFilter === "deleted";
  const topicFilter = searchParams.get("topic") || "";
  const searchParam = searchParams.get("search") || "";
  const sortByParam = searchParams.get("sortBy") || "updatedAt";
  const sortOrderParam = searchParams.get("sortOrder") === "asc" ? "asc" : "desc";
  const activeFilterCount =
    (statusFilter !== "all" ? 1 : 0) + (topicFilter ? 1 : 0) + (searchParam ? 1 : 0);

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value === null || value === "" || value === "all") params.delete(key);
        else params.set(key, value);
      });
      if (!("page" in updates)) params.delete("page");
      router.replace(`/admin/articles?${params.toString()}`, { scroll: false });
    },
    [searchParams, router]
  );

  const listQuery = searchParams.toString();
  const returnTo = `/admin/articles${listQuery ? `?${listQuery}` : ""}`;
  const editHref = (id: string) =>
    `/admin/articles/${id}/edit?returnTo=${encodeURIComponent(returnTo)}`;

  useEffect(() => {
    let cancelled = false;
    apiGet<{ items: TopicOption[] }>("/api/admin/topics", { pageSize: 100 })
      .then((data) => {
        if (!cancelled) setTopics(data.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setTopicsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const {
    data,
    loading,
    error,
    refresh: fetchArticles,
  } = useAdminListQuery<ArticlesListResponse>({
    path: "/api/admin/articles",
    params: {
      page,
      pageSize,
      search: searchParam,
      deleted: recycleMode ? "1" : undefined,
      status: recycleMode || statusFilter === "all" ? undefined : statusFilter,
      topic: recycleMode ? undefined : topicFilter || undefined,
      sortBy: sortByParam,
      sortOrder: sortOrderParam,
    },
  });
  const articles = useMemo(
    () => (Array.isArray(data?.items) ? data.items : EMPTY_ARTICLES),
    [data]
  );
  const total = typeof data?.pagination?.total === "number" ? data.pagination.total : 0;

  const [publishLoadingId, setPublishLoadingId] = useState<string | null>(null);
  const [pendingUnpublish, setPendingUnpublish] = useState<ArticleRow | null>(null);

  const performPublish = async (article: ArticleRow, published: boolean): Promise<boolean> => {
    if (publishLoadingId) return false;
    setPublishLoadingId(article.id);
    try {
      await apiPatch(`/api/admin/articles/${article.id}`, { published });
      const wasScheduled = articleStatus(article) === "scheduled";
      success(published ? "文章已发布" : wasScheduled ? "已取消定时发布" : "文章已下架");
      void fetchArticles();
      return true;
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败");
      return false;
    } finally {
      setPublishLoadingId(null);
    }
  };

  const togglePublish = (article: ArticleRow) => {
    if (publishLoadingId) return;
    if (article.published) {
      setPendingUnpublish(article);
      return;
    }
    void performPublish(article, true);
  };

  const [deleteTarget, setDeleteTarget] = useState<ArticleRow | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!deleteTarget) return;
    const reason = deleteReason.trim();
    if (reason.length < 2) {
      showError("请填写删除原因或工单号");
      return;
    }
    setDeleting(true);
    try {
      const runDelete = () => apiDelete(`/api/admin/articles/${deleteTarget.id}`, { reason });
      try {
        await runDelete();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      success("文章已移入回收站");
      setDeleteTarget(null);
      setDeleteReason("");
      if (articles.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        void fetchArticles();
      }
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const handleRestore = async (article: ArticleRow) => {
    if (restoringId) return;
    setRestoringId(article.id);
    try {
      await apiPost(`/api/admin/articles/${article.id}/restore`);
      success("文章已恢复为草稿");
      if (articles.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        void fetchArticles();
      }
    } catch (error) {
      showError(error instanceof Error ? error.message : "恢复失败");
    } finally {
      setRestoringId(null);
    }
  };

  const handlePurge = async () => {
    if (!purgeTarget || purging) return;
    const reason = purgeReason.trim();
    if (reason.length < 2) {
      showError("请填写彻底删除原因或工单号");
      return;
    }
    setPurging(true);
    try {
      const runPurge = () => apiDelete(`/api/admin/articles/${purgeTarget.id}?purge=1`, { reason });
      try {
        await runPurge();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await runPurge();
      }
      success("文章已彻底删除");
      setPurgeTarget(null);
      setPurgeReason("");
      if (articles.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        void fetchArticles();
      }
    } catch (error) {
      showError(error instanceof Error ? error.message : "彻底删除失败");
    } finally {
      setPurging(false);
    }
  };

  const columns: Column<ArticleRow>[] = [
    {
      key: "title",
      title: "文章",
      width: "360px",
      sortable: true,
      render: (_, article) => (
        <div className="min-w-0">
          <Link
            href={canWrite ? editHref(article.id) : `/admin/articles/${article.id}/preview`}
            className="block truncate font-medium text-ink transition-colors hover:text-brand-primary"
            title={article.title}
          >
            {article.title}
          </Link>
          <p className="truncate text-xs text-ink-muted">/{article.slug}</p>
        </div>
      ),
    },
    {
      key: "collections",
      title: "专题",
      width: "200px",
      render: (_, article) => (
        <div className="flex min-w-0 flex-wrap gap-1">
          {article.collections.length === 0 ? (
            <span className="text-sm text-ink-muted">未归类</span>
          ) : (
            article.collections.map((topic) => (
              <Badge key={topic.slug} variant="secondary">
                {topic.title}
              </Badge>
            ))
          )}
        </div>
      ),
    },
    {
      key: "published",
      title: "状态",
      width: "100px",
      align: "center",
      sortable: true,
      render: (_, article) => {
        const meta = statusMeta(articleStatus(article));
        return (
          <Badge
            variant={meta.variant}
            title={
              articleStatus(article) === "scheduled" && article.publishedAt
                ? `定时发布：${formatDateTime(article.publishedAt)}`
                : undefined
            }
          >
            {meta.label}
          </Badge>
        );
      },
    },
    {
      key: "featured",
      title: "精选",
      width: "80px",
      align: "center",
      render: (_, article) => (
        <span className="text-sm text-ink-secondary">{article.featured ? "是" : "-"}</span>
      ),
    },
    {
      key: "publishedAt",
      title: "发布时间",
      width: "144px",
      render: (_, article) => (
        <span className="text-sm text-ink-muted">
          {article.publishedAt ? formatDate(article.publishedAt) : "-"}
        </span>
      ),
    },
    {
      key: "updatedAt",
      title: "更新时间",
      width: "144px",
      sortable: true,
      render: (_, article) => (
        <span className="text-sm text-ink-muted">{formatDate(article.updatedAt)}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "200px",
      align: "right",
      render: (_, article) => {
        const deleted = Boolean(article.deletedAt);
        const scheduled = articleStatus(article) === "scheduled";
        return (
          <div className="flex items-center justify-end gap-1">
            {deleted ? (
              <>
                {canWrite && (
                  <Tooltip content="恢复为草稿" side="top">
                    <IconButton
                      label={`恢复 ${article.title}`}
                      disabled={restoringId !== null}
                      onClick={() => void handleRestore(article)}
                    >
                      <RotateCcw className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
                {canDelete && (
                  <Tooltip content="彻底删除" side="top">
                    <IconButton
                      label={`彻底删除 ${article.title}`}
                      variant="danger"
                      onClick={() => setPurgeTarget(article)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
              </>
            ) : (
              <>
                {canWrite && (
                  <Tooltip
                    content={scheduled ? "取消定时" : article.published ? "下架" : "发布"}
                    side="top"
                  >
                    <IconButton
                      label={
                        scheduled
                          ? `取消定时发布 ${article.title}`
                          : article.published
                            ? `下架 ${article.title}`
                            : `发布 ${article.title}`
                      }
                      onClick={() => togglePublish(article)}
                      disabled={publishLoadingId !== null}
                    >
                      {article.published ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip content="预览" side="top">
                  <IconButton
                    label={`预览 ${article.title}`}
                    href={`/admin/articles/${article.id}/preview`}
                    target="_blank"
                  >
                    <ScanEye className="h-4 w-4" />
                  </IconButton>
                </Tooltip>
                {canWrite && (
                  <Tooltip content="编辑" side="top">
                    <IconButton label={`编辑 ${article.title}`} href={editHref(article.id)}>
                      <Edit className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
                {canDelete && (
                  <Tooltip content="移入回收站" side="top">
                    <IconButton
                      label={`移入回收站 ${article.title}`}
                      variant="danger"
                      onClick={() => setDeleteTarget(article)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <PageStack>
      <PageHeader
        title="品牌动态文章"
        description={recycleMode ? `回收站共 ${total} 篇` : `共 ${total} 篇文章`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Images className="h-4 w-4" />}
              onClick={() => setMediaOpen(true)}
            >
              媒体库
            </Button>
            {canWrite && (
              <Button asChild variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
                <Link href={`/admin/articles/new?returnTo=${encodeURIComponent(returnTo)}`}>
                  新增文章
                </Link>
              </Button>
            )}
          </div>
        }
      />

      <ListToolbar
        activeCount={activeFilterCount}
        onClear={() => updateParams({ status: null, topic: null, search: null })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {topicsError && <span className="text-xs text-status-danger-fg">专题筛选加载失败</span>}
            {!recycleMode && (
              <div className="w-full shrink-0 sm:w-40">
                <Select
                  aria-label="按专题筛选"
                  value={topicFilter}
                  onChange={(e) => updateParams({ topic: e.target.value || null })}
                  options={[
                    { value: "", label: "全部专题" },
                    ...topics.map((topic) => ({ value: topic.slug, label: topic.title })),
                  ]}
                />
              </div>
            )}
            <SegmentedControl
              ariaLabel="按发布状态筛选"
              value={statusFilter}
              onChange={(next) => updateParams({ status: next })}
              options={STATUS_TABS.map((tab) => ({ value: tab.value, label: tab.label }))}
            />
          </div>
        }
      >
        <AdminSearchInput
          value={searchParam}
          onCommit={(next) => updateParams({ search: next || null })}
          ariaLabel="搜索文章"
          placeholder="搜索标题、slug、摘要…"
          className="md:max-w-sm"
        />
      </ListToolbar>

      {error ? (
        <ErrorState
          description={error}
          action={
            <Button variant="outline" size="sm" onClick={() => void fetchArticles()}>
              重试
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={articles}
          loading={loading}
          rowKey="id"
          stickyFirstColumn
          tableLayout="fixed"
          minWidth="1280px"
          emptyText="暂无文章"
          isFiltered={activeFilterCount > 0}
          onClearFilters={() => updateParams({ status: null, topic: null, search: null })}
          sortBy={sortByParam}
          sortOrder={sortOrderParam}
          onSort={(key, order) => updateParams({ sortBy: key, sortOrder: order })}
          pagination={{
            page,
            pageSize,
            total,
            onChange: (nextPage) => updateParams({ page: String(nextPage) }),
            onPageSizeChange: (size) => updateParams({ pageSize: String(size), page: "1" }),
          }}
          rowProps={() => ({ className: "hover:bg-surface-muted" })}
          mobileCard={(article) => {
            const deleted = Boolean(article.deletedAt);
            const status = articleStatus(article);
            const meta = statusMeta(status);
            return (
              <div className="space-y-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={
                        !article.deletedAt && canWrite
                          ? editHref(article.id)
                          : `/admin/articles/${article.id}/preview`
                      }
                      className="block truncate font-medium text-ink transition-colors hover:text-brand-primary"
                      title={article.title}
                    >
                      {article.title}
                    </Link>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                    {article.featured && <Badge variant="secondary">精选</Badge>}
                  </div>
                  <p className="truncate text-xs text-ink-muted">/{article.slug}</p>
                  <p className="mt-1 text-xs text-ink-muted">
                    {article.collections.map((topic) => topic.title).join("、") || "未归类"}
                  </p>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                  <span className="text-xs text-ink-muted">
                    {deleted && article.deletedAt
                      ? `删除于 ${formatDate(article.deletedAt)}`
                      : status === "scheduled" && article.publishedAt
                        ? `定时 ${formatDateTime(article.publishedAt)}`
                        : status === "published" && article.publishedAt
                          ? `发布于 ${formatDate(article.publishedAt)}`
                          : `更新于 ${formatDate(article.updatedAt)}`}
                  </span>
                  <div className="flex items-center justify-end gap-1">
                    {deleted ? (
                      <>
                        {canWrite && (
                          <IconButton
                            label="恢复"
                            disabled={restoringId !== null}
                            onClick={() => void handleRestore(article)}
                          >
                            <RotateCcw className="h-4 w-4" />
                          </IconButton>
                        )}
                        {canDelete && (
                          <IconButton
                            label="彻底删除"
                            variant="danger"
                            onClick={() => setPurgeTarget(article)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </IconButton>
                        )}
                      </>
                    ) : (
                      <>
                        {canWrite && (
                          <IconButton
                            label={
                              status === "scheduled"
                                ? "取消定时"
                                : article.published
                                  ? "下架"
                                  : "发布"
                            }
                            onClick={() => togglePublish(article)}
                            disabled={publishLoadingId !== null}
                          >
                            {article.published ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </IconButton>
                        )}
                        <IconButton
                          label="预览"
                          href={`/admin/articles/${article.id}/preview`}
                          target="_blank"
                        >
                          <ScanEye className="h-4 w-4" />
                        </IconButton>
                        {canWrite && (
                          <IconButton label="编辑" href={editHref(article.id)}>
                            <Edit className="h-4 w-4" />
                          </IconButton>
                        )}
                        {canDelete && (
                          <IconButton
                            label="移入回收站"
                            variant="danger"
                            onClick={() => setDeleteTarget(article)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </IconButton>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          }}
        />
      )}

      <ConfirmDialog
        open={!!pendingUnpublish}
        onClose={() => setPendingUnpublish(null)}
        onConfirm={async () => {
          if (!pendingUnpublish) return;
          const ok = await performPublish(pendingUnpublish, false);
          if (ok) setPendingUnpublish(null);
        }}
        title={
          pendingUnpublish && articleStatus(pendingUnpublish) === "scheduled"
            ? "取消定时发布"
            : "下架文章"
        }
        description={
          pendingUnpublish && articleStatus(pendingUnpublish) === "scheduled"
            ? `确定要取消「${pendingUnpublish.title}」的定时发布吗？取消后文章会回到草稿状态。`
            : `确定要下架「${pendingUnpublish?.title ?? ""}」吗？下架后文章 URL 将返回 404，并从 sitemap 移除。若只是修改内容，请使用编辑页保存。`
        }
        confirmText={
          pendingUnpublish && articleStatus(pendingUnpublish) === "scheduled" ? "取消定时" : "下架"
        }
        loading={publishLoadingId === pendingUnpublish?.id}
        type="danger"
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteReason("");
        }}
        onConfirm={handleDelete}
        title="移入回收站"
        description={`确定要把「${deleteTarget?.title ?? ""}」移入回收站吗？文章会立即从公开页面移除，可在回收站恢复；超过 30 天将自动彻底删除。`}
        confirmText="移入回收站"
        loading={deleting}
        type="danger"
        confirmDisabled={deleteReason.trim().length < 2}
      >
        <Input
          label="删除原因 / 工单号（必填）"
          value={deleteReason}
          onChange={(event) => setDeleteReason(event.target.value)}
          maxLength={200}
          placeholder="例如：内容下线 / EDIT-20261227-01"
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={!!purgeTarget}
        onClose={() => {
          setPurgeTarget(null);
          setPurgeReason("");
        }}
        onConfirm={handlePurge}
        title="彻底删除文章"
        description={`确定要彻底删除「${purgeTarget?.title ?? ""}」吗？文章、版本历史与未使用的媒体将从数据库中删除，且无法恢复。`}
        confirmText="彻底删除"
        loading={purging}
        type="danger"
        confirmDisabled={purgeReason.trim().length < 2}
      >
        <Input
          label="彻底删除原因 / 工单号（必填）"
          value={purgeReason}
          onChange={(event) => setPurgeReason(event.target.value)}
          maxLength={200}
          placeholder="例如：合规下架清理 / EDIT-20261227-02"
        />
      </ConfirmDialog>

      <MediaLibraryDialog
        open={mediaOpen}
        onClose={() => setMediaOpen(false)}
        canWrite={canWrite}
        mode="manage"
      />

      {totpModal}
    </PageStack>
  );
}
