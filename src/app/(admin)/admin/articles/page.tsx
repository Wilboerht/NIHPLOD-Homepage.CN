"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Edit, Eye, EyeOff, Plus, ScanEye, Trash2 } from "lucide-react";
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
import { Select } from "@/components/ui/Select";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet, apiPatch, ApiError } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";

interface ArticleRow {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  published: boolean;
  publishedAt: string | null;
  featured: boolean;
  updatedAt: string;
  collections: { slug: string; title: string }[];
}

interface TopicOption {
  id: string;
  slug: string;
  title: string;
}

const STATUS_TABS = [
  { value: "all", label: "全部" },
  { value: "published", label: "已发布" },
  { value: "draft", label: "草稿" },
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

  const [articles, setArticles] = useState<ArticleRow[]>([]);
  const [topics, setTopics] = useState<TopicOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [loadError, setLoadError] = useState(false);

  const pageParam = Number(searchParams.get("page"));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const pageSizeParam = Number(searchParams.get("pageSize"));
  const pageSize =
    Number.isFinite(pageSizeParam) && pageSizeParam >= 1
      ? Math.min(100, Math.floor(pageSizeParam))
      : 10;
  const statusFilter = searchParams.get("status") || "all";
  const topicFilter = searchParams.get("topic") || "";
  const searchParam = searchParams.get("search") || "";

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
        // 筛选器加载失败不阻塞列表
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const takeLatest = useLatestRequest();
  const fetchArticles = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    try {
      const data = await apiGet<{ items: ArticleRow[]; pagination: { total: number } }>(
        "/api/admin/articles",
        {
          page,
          pageSize,
          search: searchParam,
          status: statusFilter === "all" ? undefined : statusFilter,
          topic: topicFilter || undefined,
        }
      );
      if (!isLatest()) return;
      setArticles(data.items);
      setTotal(data.pagination.total);
      setLoadError(false);
    } catch (error) {
      if (!isLatest()) return;
      if (error instanceof ApiError && error.status === 401) {
        router.push("/admin-login?reauth=1");
        return;
      }
      setLoadError(true);
      showError(error instanceof Error ? error.message : "加载失败，请刷新重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [page, pageSize, searchParam, statusFilter, topicFilter, router, showError, takeLatest]);

  useEffect(() => {
    deferInEffect(fetchArticles);
  }, [fetchArticles]);

  const [publishLoadingId, setPublishLoadingId] = useState<string | null>(null);
  const [pendingUnpublish, setPendingUnpublish] = useState<ArticleRow | null>(null);

  const performPublish = async (article: ArticleRow, published: boolean): Promise<boolean> => {
    if (publishLoadingId) return false;
    setPublishLoadingId(article.id);
    try {
      await apiPatch(`/api/admin/articles/${article.id}`, { published });
      success(published ? "文章已发布" : "文章已下架");
      fetchArticles();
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
  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const runDelete = () => apiDelete(`/api/admin/articles/${deleteTarget.id}`);
      try {
        await runDelete();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      success("文章已删除");
      setDeleteTarget(null);
      if (articles.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        fetchArticles();
      }
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const columns: Column<ArticleRow>[] = [
    {
      key: "title",
      title: "文章",
      width: "360px",
      render: (_, article) => (
        <div className="min-w-0">
          <Link
            href={editHref(article.id)}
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
      render: (_, article) => (
        <Badge variant={article.published ? "success" : "default"}>
          {article.published ? "已发布" : "草稿"}
        </Badge>
      ),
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
      render: (_, article) => (
        <span className="text-sm text-ink-muted">{formatDate(article.updatedAt)}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "200px",
      align: "right",
      render: (_, article) => (
        <div className="flex items-center justify-end gap-1">
          {canWrite && (
            <Tooltip content={article.published ? "下架" : "发布"} side="top">
              <IconButton
                label={article.published ? `下架 ${article.title}` : `发布 ${article.title}`}
                onClick={() => togglePublish(article)}
                disabled={publishLoadingId !== null}
              >
                {article.published ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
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
            <Tooltip content="删除" side="top">
              <IconButton
                label={`删除 ${article.title}`}
                variant="danger"
                onClick={() => setDeleteTarget(article)}
              >
                <Trash2 className="h-4 w-4" />
              </IconButton>
            </Tooltip>
          )}
        </div>
      ),
    },
  ];

  return (
    <PageStack>
      <PageHeader
        title="品牌动态文章"
        description={`共 ${total} 篇文章`}
        actions={
          canWrite ? (
            <Button asChild variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
              <Link href={`/admin/articles/new?returnTo=${encodeURIComponent(returnTo)}`}>
                新增文章
              </Link>
            </Button>
          ) : undefined
        }
      />

      <ListToolbar
        activeCount={
          (searchParam ? 1 : 0) + (statusFilter !== "all" ? 1 : 0) + (topicFilter ? 1 : 0)
        }
        onClear={() => updateParams({ search: null, status: null, topic: null })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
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

      {loadError ? (
        <ErrorState
          action={
            <Button variant="outline" size="sm" onClick={fetchArticles}>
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
          pagination={{
            page,
            pageSize,
            total,
            onChange: (nextPage) => updateParams({ page: String(nextPage) }),
            onPageSizeChange: (size) => updateParams({ pageSize: String(size), page: "1" }),
          }}
          rowProps={() => ({ className: "hover:bg-surface-muted" })}
          mobileCard={(article) => (
            <div className="space-y-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={editHref(article.id)}
                    className="truncate font-medium text-ink transition-colors hover:text-brand-primary"
                  >
                    {article.title}
                  </Link>
                  <Badge variant={article.published ? "success" : "default"}>
                    {article.published ? "已发布" : "草稿"}
                  </Badge>
                  {article.featured && <Badge variant="secondary">精选</Badge>}
                </div>
                <p className="truncate text-xs text-ink-muted">/{article.slug}</p>
                <p className="mt-1 text-xs text-ink-muted">
                  {article.collections.map((topic) => topic.title).join("、") || "未归类"}
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                <span className="text-xs text-ink-muted">
                  {article.publishedAt
                    ? `发布于 ${formatDate(article.publishedAt)}`
                    : `更新于 ${formatDate(article.updatedAt)}`}
                </span>
                <div className="flex items-center justify-end gap-1">
                  {canWrite && (
                    <IconButton
                      label={article.published ? "下架" : "发布"}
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
                      label="删除"
                      variant="danger"
                      onClick={() => setDeleteTarget(article)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  )}
                </div>
              </div>
            </div>
          )}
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
        title="下架文章"
        description={`确定要下架「${pendingUnpublish?.title ?? ""}」吗？下架后文章 URL 将返回 404，并从 sitemap 移除。若只是修改内容，请使用编辑页保存。`}
        confirmText="下架"
        loading={publishLoadingId === pendingUnpublish?.id}
        type="danger"
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="确认删除文章"
        description={`确定要删除「${deleteTarget?.title ?? ""}」吗？删除后文章 URL 将返回 404，且无法恢复。建议优先使用下架。`}
        confirmText="删除"
        loading={deleting}
        type="danger"
      />
      {totpModal}
    </PageStack>
  );
}
