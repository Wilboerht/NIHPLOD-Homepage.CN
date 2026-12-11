"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Edit, ExternalLink, Plus, Trash2 } from "lucide-react";
import {
  AdminSearchInput,
  DataTable,
  ErrorState,
  IconButton,
  ListToolbar,
  PageHeader,
  PageStack,
  RequirePermission,
  type Column,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet, ApiError } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import {
  JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES,
  JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION,
} from "@/config/journal";

type TopicIndexState =
  "INDEXABLE" | "DISABLED" | "DESCRIPTION_TOO_SHORT" | "NOT_ENOUGH_PUBLISHED" | "UNKNOWN";

interface TopicRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  featured: boolean;
  indexable: boolean;
  order: number;
  publishedCount: number;
  itemCount: number;
  canIndex: boolean;
  indexState: TopicIndexState;
  updatedAt: string;
}

function indexStateLabel(state: TopicIndexState): string {
  switch (state) {
    case "INDEXABLE":
      return "可索引";
    case "DISABLED":
      return "未开启";
    case "DESCRIPTION_TOO_SHORT":
      return `导语需≥${JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION}字`;
    case "NOT_ENOUGH_PUBLISHED":
      return `已发布需≥${JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES}篇`;
    default:
      return "待达标";
  }
}

export default function AdminTopicsPage() {
  return (
    <RequirePermission permission="articles:read">
      <AdminTopicsContent />
    </RequirePermission>
  );
}

function AdminTopicsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { can } = useAdminPermissions();
  const canWrite = can("articles:write");
  const canDelete = can("articles:delete");

  const [topics, setTopics] = useState<TopicRow[]>([]);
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
  const searchParam = searchParams.get("search") || "";
  const sortByParam = searchParams.get("sortBy") || "order";
  const sortOrderParam =
    searchParams.get("sortOrder") === "desc" || sortByParam !== "order" ? "desc" : "asc";

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value === null || value === "") params.delete(key);
        else params.set(key, value);
      });
      if (!("page" in updates)) params.delete("page");
      router.replace(`/admin/topics?${params.toString()}`, { scroll: false });
    },
    [searchParams, router]
  );

  const listQuery = searchParams.toString();
  const returnTo = `/admin/topics${listQuery ? `?${listQuery}` : ""}`;
  const editHref = (id: string) =>
    `/admin/topics/${id}/edit?returnTo=${encodeURIComponent(returnTo)}`;

  const takeLatest = useLatestRequest();
  const fetchTopics = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    try {
      const data = await apiGet<{ items: TopicRow[]; pagination: { total: number } }>(
        "/api/admin/topics",
        { page, pageSize, search: searchParam, sortBy: sortByParam, sortOrder: sortOrderParam }
      );
      if (!isLatest()) return;
      setTopics(data.items);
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
  }, [page, pageSize, searchParam, sortByParam, sortOrderParam, router, showError, takeLatest]);

  useEffect(() => {
    deferInEffect(fetchTopics);
  }, [fetchTopics]);

  const [deleteTarget, setDeleteTarget] = useState<TopicRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!deleteTarget || deleteTarget.itemCount > 0) return;
    setDeleting(true);
    try {
      const runDelete = () => apiDelete(`/api/admin/topics/${deleteTarget.id}`);
      try {
        await runDelete();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      success("专题已删除");
      setDeleteTarget(null);
      if (topics.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        fetchTopics();
      }
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const columns: Column<TopicRow>[] = [
    {
      key: "title",
      title: "专题",
      width: "320px",
      sortable: true,
      render: (_, topic) => (
        <div className="min-w-0">
          {canWrite ? (
            <Link
              href={editHref(topic.id)}
              className="block truncate font-medium text-ink transition-colors hover:text-brand-primary"
              title={topic.title}
            >
              {topic.title}
            </Link>
          ) : (
            <Link
              href={`/journal/topics/${topic.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block truncate font-medium text-ink transition-colors hover:text-brand-primary"
              title={topic.title}
            >
              {topic.title}
            </Link>
          )}
          <p className="truncate text-xs text-ink-muted">
            /journal/topics/{topic.slug}
            {topic.subtitle ? ` · ${topic.subtitle}` : ""}
          </p>
        </div>
      ),
    },
    {
      key: "articles",
      title: "已发布 / 总数",
      width: "130px",
      align: "center",
      render: (_, topic) => (
        <span className="text-sm text-ink-secondary">
          {topic.publishedCount}
          <span className="text-ink-muted"> / {topic.itemCount}</span>
        </span>
      ),
    },
    {
      key: "index",
      title: "索引状态",
      width: "150px",
      align: "center",
      render: (_, topic) => (
        <Badge
          variant={topic.canIndex ? "success" : topic.indexable ? "warning" : "default"}
          title={`已发布 ${topic.publishedCount} 篇；导语需 ${JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION} 字、已发布需 ${JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES} 篇`}
        >
          {indexStateLabel(topic.indexState)}
        </Badge>
      ),
    },
    {
      key: "featured",
      title: "首页精选",
      width: "100px",
      align: "center",
      render: (_, topic) => (
        <span className="text-sm text-ink-secondary">{topic.featured ? "是" : "-"}</span>
      ),
    },
    {
      key: "order",
      title: "排序",
      width: "80px",
      align: "center",
      sortable: true,
      render: (_, topic) => <span className="text-sm text-ink-muted">{topic.order}</span>,
    },
    {
      key: "updatedAt",
      title: "更新时间",
      width: "144px",
      sortable: true,
      render: (_, topic) => (
        <span className="text-sm text-ink-muted">{formatDate(topic.updatedAt)}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "152px",
      align: "right",
      render: (_, topic) => (
        <div className="flex items-center justify-end gap-1">
          <Tooltip content="查看前台专题" side="top">
            <IconButton
              label={`查看 ${topic.title}`}
              href={`/journal/topics/${topic.slug}`}
              target="_blank"
            >
              <ExternalLink className="h-4 w-4" />
            </IconButton>
          </Tooltip>
          {canWrite && (
            <Tooltip content="编辑" side="top">
              <IconButton label={`编辑 ${topic.title}`} href={editHref(topic.id)}>
                <Edit className="h-4 w-4" />
              </IconButton>
            </Tooltip>
          )}
          {canDelete && (
            <Tooltip content="删除" side="top">
              <IconButton
                label={`删除 ${topic.title}`}
                variant="danger"
                onClick={() => setDeleteTarget(topic)}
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
        title="品牌动态专题"
        description={`共 ${total} 个专题`}
        actions={
          canWrite ? (
            <Button asChild variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
              <Link href={`/admin/topics/new?returnTo=${encodeURIComponent(returnTo)}`}>
                新增专题
              </Link>
            </Button>
          ) : undefined
        }
      />

      <ListToolbar activeCount={searchParam ? 1 : 0} onClear={() => updateParams({ search: null })}>
        <AdminSearchInput
          value={searchParam}
          onCommit={(next) => updateParams({ search: next || null })}
          ariaLabel="搜索专题"
          placeholder="搜索专题名称、slug…"
          className="md:max-w-sm"
        />
      </ListToolbar>

      {loadError ? (
        <ErrorState
          action={
            <Button variant="outline" size="sm" onClick={fetchTopics}>
              重试
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={topics}
          loading={loading}
          rowKey="id"
          stickyFirstColumn
          tableLayout="fixed"
          minWidth="1040px"
          emptyText="暂无专题"
          isFiltered={Boolean(searchParam)}
          onClearFilters={() => updateParams({ search: null })}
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
          mobileCard={(topic) => (
            <div className="space-y-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {canWrite ? (
                    <Link
                      href={editHref(topic.id)}
                      className="truncate font-medium text-ink transition-colors hover:text-brand-primary"
                    >
                      {topic.title}
                    </Link>
                  ) : (
                    <Link
                      href={`/journal/topics/${topic.slug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate font-medium text-ink transition-colors hover:text-brand-primary"
                    >
                      {topic.title}
                    </Link>
                  )}
                  <Badge
                    variant={topic.canIndex ? "success" : topic.indexable ? "warning" : "default"}
                  >
                    {indexStateLabel(topic.indexState)}
                  </Badge>
                  {topic.featured && <Badge variant="secondary">精选</Badge>}
                </div>
                <p className="truncate text-xs text-ink-muted">/{topic.slug}</p>
                <p className="mt-1 text-xs text-ink-muted">
                  {topic.publishedCount} 篇已发布 · 共 {topic.itemCount} 篇 · 排序 {topic.order}
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                <span className="text-xs text-ink-muted">更新于 {formatDate(topic.updatedAt)}</span>
                <div className="flex items-center justify-end gap-1">
                  <IconButton
                    label="查看前台专题"
                    href={`/journal/topics/${topic.slug}`}
                    target="_blank"
                  >
                    <ExternalLink className="h-4 w-4" />
                  </IconButton>
                  {canWrite && (
                    <IconButton label="编辑" href={editHref(topic.id)}>
                      <Edit className="h-4 w-4" />
                    </IconButton>
                  )}
                  {canDelete && (
                    <IconButton
                      label="删除"
                      variant="danger"
                      onClick={() => setDeleteTarget(topic)}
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
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={deleteTarget && deleteTarget.itemCount > 0 ? "无法删除专题" : "确认删除专题"}
        description={
          deleteTarget && deleteTarget.itemCount > 0
            ? `「${deleteTarget.title}」下还有 ${deleteTarget.itemCount} 篇文章。请先在编辑页移除全部文章后再删除。`
            : `确定要删除「${deleteTarget?.title ?? ""}」吗？此操作无法撤销。`
        }
        confirmText="删除"
        loading={deleting}
        type="danger"
        confirmDisabled={!!deleteTarget && deleteTarget.itemCount > 0}
      />
      {totpModal}
    </PageStack>
  );
}
