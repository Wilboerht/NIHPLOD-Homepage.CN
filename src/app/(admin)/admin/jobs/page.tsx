"use client";
import {
  TableCheckbox,
  DataTable,
  ErrorState,
  IconButton,
  ListToolbar,
  PageHeader,
  PageStack,
  RequirePermission,
  type Column,
} from "@/components/admin";

import { useMemo, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Edit, Eye, EyeOff, MapPin, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { AdminSearchInput } from "@/components/admin/AdminSearchInput";
import { SegmentedControl } from "@/components/admin/SegmentedControl";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import { formatDate } from "@/lib/format";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";
import { useRowSelection } from "@/hooks/useRowSelection";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";

interface Job {
  id: string;
  title: string;
  titleEn: string;
  location: string;
  type: string;
  salary: string | null;
  published: boolean;
  createdAt: string;
  updatedAt: string;
  _count: { applications: number };
}

const EMPTY_JOBS: Job[] = [];

const JOB_TYPE_LABELS: Record<string, string> = {
  fulltime: "全职",
  parttime: "兼职",
  intern: "实习",
};

const STATUS_TABS = [
  { value: "all", label: "全部" },
  { value: "published", label: "已发布" },
  { value: "draft", label: "草稿" },
] as const;

export default function AdminJobsPage() {
  return (
    <RequirePermission permission="jobs:read">
      <AdminJobsContent />
    </RequirePermission>
  );
}

function AdminJobsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();

  // page/pageSize/status/search 同步到 URL（与产品列表一致，刷新/分享后保留筛选；非法值回退默认）
  const pageParam = Number(searchParams.get("page"));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const pageSizeParam = Number(searchParams.get("pageSize"));
  const pageSize =
    Number.isFinite(pageSizeParam) && pageSizeParam >= 1
      ? Math.min(100, Math.floor(pageSizeParam))
      : 10;
  const statusFilter = searchParams.get("status") || "all";
  const searchParam = searchParams.get("search") || "";

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value === null || value === "" || value === "all") {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      });
      // 更改筛选条件时重置页码
      if (!("page" in updates)) {
        params.delete("page");
      }
      router.replace(`/admin/jobs?${params.toString()}`, { scroll: false });
    },
    [searchParams, router]
  );

  const listQuery = searchParams.toString();
  const returnTo = `/admin/jobs${listQuery ? `?${listQuery}` : ""}`;
  const editHref = (id: string) =>
    `/admin/jobs/${id}/edit?returnTo=${encodeURIComponent(returnTo)}`;

  // 勾选状态：翻页/搜索/筛选变化时自动清空
  const selection = useRowSelection<Job>(
    (job) => job.id,
    `${page}|${pageSize}|${searchParam}|${statusFilter}`
  );
  // 删除确认
  const [deleteTarget, setDeleteTarget] = useState<Job | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);
  const [batchDeleteReason, setBatchDeleteReason] = useState("");
  const [batchActionLoading, setBatchActionLoading] = useState<string | null>(null);
  // 行内发布/下架防抖：进行中禁用按钮，避免连点发出多个 PATCH
  const [publishLoadingId, setPublishLoadingId] = useState<string | null>(null);

  // 权限：发布需要 jobs:write，删除需要 jobs:delete，批量删除需要 jobs:batch-delete
  const { can: canAdmin } = useAdminPermissions();
  const canWriteJobs = canAdmin("jobs:write");
  const canDeleteJobs = canAdmin("jobs:delete");
  const canBatchDelete = canAdmin("jobs:batch-delete");
  const canViewApplications = canAdmin("applications:read");
  // 无任何操作权限时不展示勾选列
  const canSelect = canWriteJobs || canDeleteJobs || canBatchDelete;

  // 获取职位列表
  const {
    data,
    loading,
    error,
    refresh: fetchJobs,
  } = useAdminListQuery<{ items: Job[]; pagination: { total: number } }>({
    path: "/api/admin/jobs",
    params: {
      page,
      pageSize,
      search: searchParam,
      status: statusFilter === "all" ? undefined : statusFilter,
    },
  });
  const jobs = useMemo(() => (Array.isArray(data?.items) ? data.items : EMPTY_JOBS), [data]);
  const total = typeof data?.pagination?.total === "number" ? data.pagination.total : 0;

  // 切换发布状态（publishLoadingId 防连点）
  const togglePublish = async (job: Job) => {
    if (publishLoadingId) return;
    setPublishLoadingId(job.id);
    try {
      await apiPatch(`/api/admin/jobs/${job.id}`, { published: !job.published });
      success(job.published ? "已取消发布" : "已发布");
      void fetchJobs();
    } catch {
      showError("操作失败");
    } finally {
      setPublishLoadingId(null);
    }
  };

  // 删除职位
  const handleDelete = async () => {
    if (!deleteTarget) return;
    const reason = deleteReason.trim();
    if (reason.length < 2) {
      showError("请填写删除原因或工单号");
      return;
    }

    setDeleting(true);
    try {
      const runDelete = () => apiDelete(`/api/admin/jobs/${deleteTarget.id}`, { reason });
      try {
        await runDelete();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      success("职位已删除");
      setDeleteTarget(null);
      setDeleteReason("");
      // 删光当前页最后一条时回退一页
      if (jobs.length === 1 && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        void fetchJobs();
      }
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  // 批量操作（返回是否成功，供确认弹窗决定是否关闭）
  const handleBatchAction = async (
    action: "publish" | "unpublish" | "delete"
  ): Promise<boolean> => {
    if (selection.selectedCount === 0) return false;
    const reason = action === "delete" ? batchDeleteReason.trim() : "";
    if (action === "delete" && reason.length < 2) {
      showError("请填写批量删除原因或工单号");
      return false;
    }
    setBatchActionLoading(action);

    try {
      const submit = () =>
        apiPost<{ message: string }>("/api/admin/jobs/batch", {
          ids: Array.from(selection.selectedIds),
          action,
          ...(reason ? { reason } : {}),
        });

      let data: { message: string };
      try {
        data = await submit();
      } catch (err) {
        if (action !== "delete" || !isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return false;
        data = await submit();
      }

      success(data.message);
      if (action === "delete") setBatchDeleteReason("");
      // 批量删光当前页时回退一页
      const deletesWholePage =
        action === "delete" &&
        jobs.length > 0 &&
        jobs.every((job) => selection.selectedIds.has(job.id));
      selection.clear();
      if (deletesWholePage && page > 1) {
        updateParams({ page: String(page - 1) });
      } else {
        await fetchJobs();
      }
      return true;
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败");
      return false;
    } finally {
      setBatchActionLoading(null);
    }
  };

  // 表格列定义（无任何写/删权限时不展示勾选列）
  const selectColumn: Column<Job> = {
    key: "select",
    title: (
      <TableCheckbox
        checked={selection.isAllSelected(jobs)}
        ref={(el) => {
          if (el) el.indeterminate = selection.isIndeterminate(jobs);
        }}
        onChange={() => selection.toggleAll(jobs, !selection.isAllSelected(jobs))}
        label="全选本页职位"
      />
    ),
    width: "48px",
    align: "center",
    render: (_, job) => (
      <TableCheckbox
        checked={selection.isSelected(job)}
        onChange={() => selection.toggle(job)}
        label={`选择 ${job.title}`}
      />
    ),
  };

  const columns: Column<Job>[] = [
    ...(canSelect ? [selectColumn] : []),
    {
      key: "title",
      title: "职位",
      width: "280px",
      render: (_, job) => (
        <div className="min-w-0">
          {canWriteJobs ? (
            <Link
              href={editHref(job.id)}
              className="block truncate font-medium text-ink transition-colors hover:text-brand-primary"
              title={job.title}
            >
              {job.title}
            </Link>
          ) : (
            <span className="block truncate font-medium text-ink" title={job.title}>
              {job.title}
            </span>
          )}
          <p className="truncate text-xs text-ink-muted" title={job.titleEn}>
            {job.titleEn}
          </p>
        </div>
      ),
    },
    {
      key: "type",
      title: "类型",
      width: "100px",
      render: (_, job) => (
        <span className="text-sm text-ink-secondary">
          {JOB_TYPE_LABELS[job.type] || job.type || "-"}
        </span>
      ),
    },
    {
      key: "location",
      title: "工作地点",
      width: "140px",
      render: (_, job) => (
        <span
          className="flex min-w-0 items-center gap-1 text-sm text-ink-secondary"
          title={job.location || undefined}
        >
          <MapPin className="h-3.5 w-3.5 flex-shrink-0 text-ink-muted" />
          <span className="min-w-0 truncate">{job.location || "-"}</span>
        </span>
      ),
    },
    {
      key: "salary",
      title: "薪资",
      width: "140px",
      render: (_, job) => (
        <span className="block truncate text-sm text-ink-secondary" title={job.salary || undefined}>
          {job.salary || "-"}
        </span>
      ),
    },
    {
      key: "published",
      title: "状态",
      width: "100px",
      align: "center",
      render: (_, job) => (
        <Badge variant={job.published ? "success" : "default"}>
          {job.published ? "已发布" : "草稿"}
        </Badge>
      ),
    },
    {
      key: "applications",
      title: "申请",
      width: "90px",
      align: "center",
      render: (_, job) =>
        canViewApplications ? (
          <Link href={`/admin/applications?jobId=${job.id}`} title={`查看 ${job.title} 的申请`}>
            <Badge variant={job._count.applications > 0 ? "secondary" : "default"}>
              {job._count.applications}
            </Badge>
          </Link>
        ) : (
          <span className="text-ink-muted">-</span>
        ),
    },
    {
      key: "updatedAt",
      title: "更新时间",
      width: "144px",
      render: (_, job) => (
        <span className="text-sm text-ink-muted">{formatDate(job.updatedAt)}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "152px",
      align: "right",
      render: (_, job) => (
        <div className="flex items-center justify-end gap-1">
          {canWriteJobs && (
            <Tooltip content={job.published ? "取消发布" : "发布"} side="top">
              <IconButton
                label={job.published ? `取消发布 ${job.title}` : `发布 ${job.title}`}
                onClick={() => togglePublish(job)}
                disabled={publishLoadingId !== null}
              >
                {job.published ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </IconButton>
            </Tooltip>
          )}
          {canWriteJobs && (
            <Tooltip content="编辑" side="top">
              <IconButton label={`编辑 ${job.title}`} href={editHref(job.id)}>
                <Edit className="h-4 w-4" />
              </IconButton>
            </Tooltip>
          )}
          {canDeleteJobs && (
            <Tooltip content="删除" side="top">
              <IconButton
                label={`删除 ${job.title}`}
                variant="danger"
                onClick={() => setDeleteTarget(job)}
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
    <RequirePermission permission="jobs:read">
      <PageStack>
        {/* 头部 */}
        <PageHeader
          title="职位管理"
          description={`共 ${total} 个职位`}
          actions={
            canWriteJobs ? (
              <Button asChild variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
                <Link href={`/admin/jobs/new?returnTo=${encodeURIComponent(returnTo)}`}>
                  新增职位
                </Link>
              </Button>
            ) : undefined
          }
        />

        {/* 筛选栏：搜索 + 发布状态，单行排列 */}
        <ListToolbar
          actions={
            <SegmentedControl
              ariaLabel="按发布状态筛选"
              value={statusFilter}
              onChange={(next) => updateParams({ status: next })}
              options={STATUS_TABS.map((tab) => ({ value: tab.value, label: tab.label }))}
            />
          }
        >
          <AdminSearchInput
            value={searchParam}
            onCommit={(next) => updateParams({ search: next || null })}
            ariaLabel="搜索职位"
            placeholder="搜索职位..."
            className="md:max-w-sm"
          />
        </ListToolbar>

        {/* 批量操作 */}
        {selection.selectedCount > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-subtle px-3 py-2.5">
            <span className="mr-1 text-sm text-ink/80">已选 {selection.selectedCount} 项</span>
            {canWriteJobs && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleBatchAction("publish")}
                  loading={batchActionLoading === "publish"}
                  disabled={batchActionLoading !== null && batchActionLoading !== "publish"}
                >
                  批量发布
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleBatchAction("unpublish")}
                  loading={batchActionLoading === "unpublish"}
                  disabled={batchActionLoading !== null && batchActionLoading !== "unpublish"}
                >
                  批量下架
                </Button>
              </>
            )}
            {canBatchDelete && (
              <Button
                size="sm"
                variant="danger"
                onClick={() => setShowBatchDeleteConfirm(true)}
                disabled={batchActionLoading !== null}
              >
                批量删除
              </Button>
            )}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={selection.clear}>
              取消选择
            </Button>
          </div>
        )}

        {/* 职位列表 */}
        {error ? (
          <ErrorState
            description={error}
            action={
              <Button variant="outline" size="sm" onClick={() => void fetchJobs()}>
                重试
              </Button>
            }
          />
        ) : (
          <DataTable
            columns={columns}
            data={jobs}
            loading={loading}
            rowKey="id"
            stickyFirstColumn
            tableLayout="fixed"
            minWidth="1200px"
            emptyText="暂无职位数据"
            pagination={{
              page,
              pageSize,
              total,
              onChange: (p) => updateParams({ page: String(p) }),
              onPageSizeChange: (size) => updateParams({ pageSize: String(size), page: "1" }),
            }}
            rowProps={() => ({ className: "hover:bg-surface-muted" })}
            mobileCard={(job) => (
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  {canSelect && (
                    <label className="-ml-2 flex h-11 w-9 flex-shrink-0 items-center justify-center">
                      <TableCheckbox
                        checked={selection.isSelected(job)}
                        onChange={() => selection.toggle(job)}
                        label={`选择 ${job.title}`}
                      />
                    </label>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {canWriteJobs ? (
                        <Link
                          href={editHref(job.id)}
                          className="truncate font-medium text-ink transition-colors hover:text-brand-primary"
                        >
                          {job.title}
                        </Link>
                      ) : (
                        <span className="truncate font-medium text-ink">{job.title}</span>
                      )}
                      <Badge variant={job.published ? "success" : "default"}>
                        {job.published ? "已发布" : "草稿"}
                      </Badge>
                    </div>
                    <p className="truncate text-xs text-ink-muted">{job.titleEn}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" />
                        {job.location || "-"}
                      </span>
                      <span>{JOB_TYPE_LABELS[job.type] || job.type || "-"}</span>
                      {job.salary && <span>{job.salary}</span>}
                      {canViewApplications && (
                        <Link
                          href={`/admin/applications?jobId=${job.id}`}
                          className="hover:text-brand-primary hover:underline"
                        >
                          {job._count.applications} 份申请
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                  <span className="text-xs text-ink-muted">更新于 {formatDate(job.updatedAt)}</span>
                  <div className="flex items-center justify-end gap-1">
                    {canWriteJobs && (
                      <Tooltip content={job.published ? "取消发布" : "发布"} side="top">
                        <IconButton
                          label={job.published ? `取消发布 ${job.title}` : `发布 ${job.title}`}
                          onClick={() => togglePublish(job)}
                          disabled={publishLoadingId !== null}
                        >
                          {job.published ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </IconButton>
                      </Tooltip>
                    )}
                    {canWriteJobs && (
                      <Tooltip content="编辑" side="top">
                        <IconButton label={`编辑 ${job.title}`} href={editHref(job.id)}>
                          <Edit className="h-4 w-4" />
                        </IconButton>
                      </Tooltip>
                    )}
                    {canDeleteJobs && (
                      <Tooltip content="删除" side="top">
                        <IconButton
                          label={`删除 ${job.title}`}
                          variant="danger"
                          onClick={() => setDeleteTarget(job)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </Tooltip>
                    )}
                  </div>
                </div>
              </div>
            )}
          />
        )}

        {/* 删除确认（有申请时提示删除会被 API 拒绝，与后端行为一致） */}
        <ConfirmDialog
          open={!!deleteTarget}
          onClose={() => {
            setDeleteTarget(null);
            setDeleteReason("");
          }}
          onConfirm={handleDelete}
          title="确认删除"
          description={
            deleteTarget && deleteTarget._count.applications > 0
              ? `该职位已有 ${deleteTarget._count.applications} 份申请，删除将被拒绝。建议改为下架以保留候选人数据。`
              : `确定要删除职位「${deleteTarget?.title}」吗？此操作无法撤销。`
          }
          confirmText="删除"
          loading={deleting}
          type="danger"
          confirmDisabled={
            (!!deleteTarget && deleteTarget._count.applications > 0) ||
            deleteReason.trim().length < 2
          }
        >
          <Input
            label="删除原因 / 工单号（必填）"
            value={deleteReason}
            onChange={(event) => setDeleteReason(event.target.value)}
            maxLength={200}
            placeholder="例如：岗位取消招聘 / HR-20261227-01"
          />
        </ConfirmDialog>

        {/* 批量删除确认（失败时保持弹窗打开） */}
        <ConfirmDialog
          open={showBatchDeleteConfirm}
          onClose={() => {
            setShowBatchDeleteConfirm(false);
            setBatchDeleteReason("");
          }}
          onConfirm={async () => {
            const ok = await handleBatchAction("delete");
            if (ok) setShowBatchDeleteConfirm(false);
          }}
          title="批量删除"
          description={`确定要删除选中的 ${selection.selectedCount} 项？此操作不可恢复。`}
          confirmText="确定删除"
          loading={batchActionLoading === "delete"}
          type="danger"
          confirmDisabled={batchDeleteReason.trim().length < 2}
        >
          <Input
            label="批量删除原因 / 工单号（必填）"
            value={batchDeleteReason}
            onChange={(event) => setBatchDeleteReason(event.target.value)}
            maxLength={200}
            placeholder="例如：岗位批量下线 / HR-20261227-01"
          />
        </ConfirmDialog>
        {totpModal}
      </PageStack>
    </RequirePermission>
  );
}
