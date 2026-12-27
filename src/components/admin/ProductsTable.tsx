"use client";
import { TableCheckbox } from "./TableCheckbox";

import { useState, useMemo, useCallback } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { Pencil, Trash2, Eye, EyeOff, Sparkles } from "lucide-react";
import { DataTable, Column, IconButton } from "@/components/admin";
import { Badge, DotBadge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { apiPost, apiPatch, apiDelete, ApiError } from "@/lib/api-client";
import { useRowSelection } from "@/hooks/useRowSelection";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { formatPrice } from "@/lib/utils";
import { formatDateTimeNumeric as formatDateTime } from "@/lib/format";

// 产品类型
interface ProductItem {
  id: string;
  name: string;
  nameEn: string;
  slug: string;
  price: number;
  capacity: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    visible?: boolean;
  };
  image: {
    id: string;
    url: string;
    alt: string | null;
  } | null;
  published: boolean;
  effectivePublished?: boolean;
  advisorAiEnabled: boolean;
  advisorAiEffective?: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
}

interface ProductsTableProps {
  products: ProductItem[];
  loading?: boolean;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  onRefresh: () => void;
  onSort?: (key: string, order: "asc" | "desc") => void;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  /** 是否可删除单个产品（需 products:delete） */
  canDelete?: boolean;
  /** 是否可批量删除（需 products:batch-delete） */
  canBatchDelete?: boolean;
  /** 是否可发布/上架（需 products:write） */
  canWrite?: boolean;
  /** 是否可进入编辑页（需 products:write + categories:read） */
  canEdit?: boolean;
  /** 当前是否处于筛选状态（用于空态提示与清除筛选） */
  isFiltered?: boolean;
  onClearFilters?: () => void;
}

export function ProductsTable({
  products,
  loading = false,
  pagination,
  onPageChange,
  onPageSizeChange,
  onRefresh,
  onSort,
  sortBy,
  sortOrder,
  canDelete = false,
  canBatchDelete = false,
  canWrite = false,
  canEdit = canWrite,
  isFiltered = false,
  onClearFilters,
}: ProductsTableProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const listQuery = searchParams.toString();
  const returnTo = `/admin/products${listQuery ? `?${listQuery}` : ""}`;
  const editHref = useCallback(
    (id: string) => `/admin/products/${id}/edit?returnTo=${encodeURIComponent(returnTo)}`,
    [returnTo]
  );

  // 勾选状态：当前页数据内容变化（翻页/筛选/刷新）时自动清空
  const selection = useRowSelection<ProductItem>(
    (p) => p.id,
    `${pagination.page}|${pagination.pageSize}|${products.map((p) => p.id).join(",")}`
  );
  const selectedIds = useMemo(() => Array.from(selection.selectedIds), [selection.selectedIds]);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const { error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean;
    id?: string;
    name?: string;
    batch?: boolean;
  }>({ open: false });
  const [deleteReason, setDeleteReason] = useState("");
  const [publishConfirm, setPublishConfirm] = useState<{
    open: boolean;
    id?: string;
    name?: string;
    batch?: boolean;
    count?: number;
  }>({ open: false });

  // 全选/取消全选
  const handleSelectAll = useCallback(() => {
    selection.toggleAll(products, !selection.isAllSelected(products));
  }, [products, selection]);

  // 切换发布状态；返回是否成功，供下架确认弹窗决定是否关闭
  const handleTogglePublish = useCallback(
    async (id: string, currentlyPublished: boolean): Promise<boolean> => {
      setActionLoading(id);
      try {
        await apiPatch(`/api/admin/products/${id}`, { published: !currentlyPublished });
        onRefresh();
        return true;
      } catch (err) {
        showError(err instanceof ApiError ? err.message : "操作失败，请重试");
        return false;
      } finally {
        setActionLoading(null);
      }
    },
    [onRefresh, showError]
  );

  // 已发布产品下架前必须二次确认，避免误触；发布直接执行
  const requestTogglePublish = useCallback(
    (record: ProductItem) => {
      if (record.published) {
        setPublishConfirm({ open: true, id: record.id, name: record.name });
        return;
      }
      void handleTogglePublish(record.id, record.published);
    },
    [handleTogglePublish]
  );

  const handleToggleAdvisorAi = useCallback(
    async (id: string, currentlyEnabled: boolean) => {
      setActionLoading(`advisor-${id}`);
      try {
        await apiPatch(`/api/admin/products/${id}`, {
          advisorAiEnabled: !currentlyEnabled,
        });
        onRefresh();
      } catch (err) {
        showError(err instanceof ApiError ? err.message : "操作失败，请重试");
      } finally {
        setActionLoading(null);
      }
    },
    [onRefresh, showError]
  );

  // 删除产品
  const handleDelete = async () => {
    const { id, batch } = deleteConfirm;
    const reason = deleteReason.trim();
    if (reason.length < 2) {
      showError("请填写删除原因或工单号");
      return;
    }
    setActionLoading("delete");
    try {
      const runDelete = async () => {
        if (batch) {
          await apiPost("/api/admin/products/batch", {
            ids: selectedIds,
            action: "delete",
            reason,
          });
          selection.clear();
        } else if (id) {
          await apiDelete(`/api/admin/products/${id}`, { reason });
        }
      };
      try {
        await runDelete();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      // 删光当前页所有数据（单删最后一条或批量选中全页）时回退一页
      const deletesWholePage = batch
        ? products.length > 0 && products.every((p) => selection.selectedIds.has(p.id))
        : products.length === 1;
      if (deletesWholePage && pagination.page > 1) {
        onPageChange(pagination.page - 1);
      } else {
        onRefresh();
      }
      setDeleteConfirm({ open: false });
      setDeleteReason("");
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败，请重试");
    } finally {
      setActionLoading(null);
    }
  };

  // 批量发布/下架/AI 开关属于可逆日常运营操作：登录 TOTP 已足够，不再二次验证
  const handleBatchAction = async (
    action: "publish" | "unpublish" | "enable-advisor-ai" | "disable-advisor-ai"
  ): Promise<boolean> => {
    setActionLoading(action);
    try {
      await apiPost("/api/admin/products/batch", { ids: selectedIds, action });
      selection.clear();
      onRefresh();
      return true;
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "批量操作失败，请重试");
      return false;
    } finally {
      setActionLoading(null);
    }
  };

  // 下架确认：单条与批量共用；成功后关闭弹窗，失败保留以便重试
  const handleConfirmUnpublish = async () => {
    const ok = publishConfirm.batch
      ? await handleBatchAction("unpublish")
      : publishConfirm.id
        ? await handleTogglePublish(publishConfirm.id, true)
        : false;
    if (ok) setPublishConfirm({ open: false });
  };

  // 表格列定义（无任何写/删权限时不展示勾选列）
  const canSelect = canWrite || canDelete || canBatchDelete;
  const columns: Column<ProductItem>[] = useMemo(() => {
    const selectColumn: Column<ProductItem> = {
      key: "select",
      title: (
        <TableCheckbox
          checked={selection.isAllSelected(products)}
          ref={(el) => {
            if (el) el.indeterminate = selection.isIndeterminate(products);
          }}
          onChange={handleSelectAll}
          label="全选本页产品"
        />
      ),
      width: "48px",
      align: "center",
      render: (_, record) => (
        <TableCheckbox
          checked={selection.isSelected(record)}
          onChange={() => selection.toggle(record)}
          label={`选择 ${record.name}`}
        />
      ),
    };
    return [
      ...(canSelect ? [selectColumn] : []),
      {
        key: "image",
        title: "图片",
        width: "80px",
        align: "center",
        render: (_, record) => (
          <div className="h-12 w-12 overflow-hidden rounded-control bg-surface-active">
            {record.image ? (
              <Image
                src={record.image.url}
                alt={record.image.alt || record.name}
                width={48}
                height={48}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-xs text-ink-muted">
                无图
              </div>
            )}
          </div>
        ),
      },
      {
        key: "name",
        title: "产品名称",
        width: "240px",
        sortable: true,
        render: (_, record) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-ink" title={record.name}>
              {record.name}
            </p>
            <p className="truncate text-xs text-ink-muted" title={record.nameEn}>
              {record.nameEn}
            </p>
          </div>
        ),
      },
      {
        key: "category.name",
        title: "分类",
        width: "136px",
        render: (_, record) => (
          <span className="block max-w-full" title={record.category.name}>
            <Badge variant="secondary" className="max-w-full">
              <span className="min-w-0 truncate">{record.category.name}</span>
            </Badge>
          </span>
        ),
      },
      {
        key: "price",
        title: "价格",
        width: "96px",
        align: "right",
        sortable: true,
        render: (_, record) => <span className="font-medium">{formatPrice(record.price)}</span>,
      },
      {
        key: "order",
        title: "排序",
        align: "right",
        width: "88px",
        sortable: true,
        render: (_, record) => <span className="text-sm text-ink-muted">{record.order}</span>,
      },
      {
        key: "published",
        title: "状态",
        width: "80px",
        align: "center",
        render: (_, record) => (
          <DotBadge
            color={
              record.effectivePublished === false ? "yellow" : record.published ? "green" : "gray"
            }
          >
            {record.effectivePublished === false
              ? "分类隐藏"
              : record.published
                ? "已发布"
                : "草稿"}
          </DotBadge>
        ),
      },
      {
        key: "advisorAiEnabled",
        title: "AI 顾问",
        width: "96px",
        align: "center",
        render: (_, record) => {
          const label =
            record.advisorAiEffective === true
              ? "已开放"
              : !record.published
                ? "未发布"
                : record.effectivePublished === false
                  ? "分类隐藏"
                  : record.advisorAiEnabled
                    ? "待生效"
                    : "未开放";
          const color = record.advisorAiEffective === true ? "primary" : "gray";
          return (
            <Tooltip
              content={
                record.advisorAiEffective === true
                  ? "已开放给护肤顾问 AI；仍需测肤子站上架且推荐资料完整才会被使用"
                  : record.advisorAiEnabled
                    ? "已开启，但产品未发布或分类隐藏，暂不生效"
                    : "未开放给护肤顾问 AI"
              }
              side="top"
            >
              <span className="inline-flex">
                <DotBadge color={color}>{label}</DotBadge>
              </span>
            </Tooltip>
          );
        },
      },
      {
        key: "updatedAt",
        title: "更新时间",
        width: "144px",
        sortable: true,
        render: (_, record) => (
          <span className="text-sm text-ink-muted">{formatDateTime(record.updatedAt)}</span>
        ),
      },
      {
        key: "actions",
        title: "操作",
        width: "188px",
        align: "right",
        render: (_, record) => (
          <div className="flex items-center justify-end gap-1">
            {canWrite && (
              <Tooltip content={record.published ? "取消发布" : "发布"} side="top">
                <IconButton
                  label={record.published ? `取消发布 ${record.name}` : `发布 ${record.name}`}
                  onClick={() => requestTogglePublish(record)}
                  disabled={actionLoading !== null}
                >
                  {record.published ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </IconButton>
              </Tooltip>
            )}
            {canWrite && (
              <Tooltip
                content={record.advisorAiEnabled ? "关闭护肤顾问 AI" : "开放给护肤顾问 AI"}
                side="top"
              >
                <IconButton
                  label={
                    record.advisorAiEnabled
                      ? `关闭 ${record.name} 的护肤顾问 AI`
                      : `开放 ${record.name} 给护肤顾问 AI`
                  }
                  onClick={() => void handleToggleAdvisorAi(record.id, record.advisorAiEnabled)}
                  disabled={actionLoading !== null}
                >
                  <Sparkles
                    className={record.advisorAiEnabled ? "h-4 w-4 text-brand-primary" : "h-4 w-4"}
                  />
                </IconButton>
              </Tooltip>
            )}
            {canEdit && (
              <Tooltip content="编辑" side="top">
                <IconButton label={`编辑 ${record.name}`} href={editHref(record.id)}>
                  <Pencil className="h-4 w-4" />
                </IconButton>
              </Tooltip>
            )}
            {canDelete && (
              <Tooltip content="删除" side="top">
                <IconButton
                  label={`删除 ${record.name}`}
                  variant="danger"
                  onClick={() => setDeleteConfirm({ open: true, id: record.id, name: record.name })}
                  disabled={actionLoading !== null}
                >
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </Tooltip>
            )}
          </div>
        ),
      },
    ];
  }, [
    products,
    actionLoading,
    handleSelectAll,
    selection,
    canSelect,
    canDelete,
    canWrite,
    canEdit,
    requestTogglePublish,
    handleToggleAdvisorAi,
    editHref,
  ]);

  return (
    <div className="flex flex-col gap-4">
      {/* 批量操作栏 */}
      {selection.selectedCount > 0 && (
        <div className="flex items-center gap-4 rounded-control bg-brand-primary/5 px-4 py-3">
          <span className="text-sm text-ink/80">
            已选择 <strong>{selection.selectedCount}</strong> 项
          </span>
          <div className="flex gap-2">
            {canWrite && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleBatchAction("publish")}
                  loading={actionLoading === "publish"}
                  disabled={actionLoading !== null && actionLoading !== "publish"}
                >
                  发布
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPublishConfirm({
                      open: true,
                      batch: true,
                      count: selection.selectedCount,
                    })
                  }
                  loading={actionLoading === "unpublish"}
                  disabled={actionLoading !== null && actionLoading !== "unpublish"}
                >
                  取消发布
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleBatchAction("enable-advisor-ai")}
                  loading={actionLoading === "enable-advisor-ai"}
                  disabled={actionLoading !== null && actionLoading !== "enable-advisor-ai"}
                >
                  开放 AI
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleBatchAction("disable-advisor-ai")}
                  loading={actionLoading === "disable-advisor-ai"}
                  disabled={actionLoading !== null && actionLoading !== "disable-advisor-ai"}
                >
                  关闭 AI
                </Button>
              </>
            )}
            {canBatchDelete && (
              <Button
                size="sm"
                variant="danger"
                onClick={() => setDeleteConfirm({ open: true, batch: true })}
                disabled={actionLoading !== null}
              >
                删除
              </Button>
            )}
          </div>
          <button
            onClick={selection.clear}
            className="ml-auto text-sm text-ink-muted hover:text-ink/80"
          >
            取消选择
          </button>
        </div>
      )}

      {/* 数据表格 */}
      <DataTable
        columns={columns}
        data={products}
        loading={loading}
        rowKey="id"
        stickyFirstColumn
        tableLayout="fixed"
        minWidth="1080px"
        emptyText="暂无产品数据"
        emptyAction={
          canEdit
            ? {
                label: "新增产品",
                onClick: () =>
                  router.push(`/admin/products/new?returnTo=${encodeURIComponent(returnTo)}`),
              }
            : undefined
        }
        isFiltered={isFiltered}
        onClearFilters={onClearFilters}
        onRowClick={canEdit ? (record) => router.push(editHref(record.id)) : undefined}
        ariaLabel="产品列表"
        mobileCard={(record) => (
          <div className="space-y-3">
            <div className="flex items-start gap-3">
              {canSelect && (
                <label className="-ml-2 flex h-11 w-9 flex-shrink-0 items-center justify-center">
                  <TableCheckbox
                    checked={selection.isSelected(record)}
                    onChange={() => selection.toggle(record)}
                    label={`选择 ${record.name}`}
                  />
                </label>
              )}
              <div className="h-12 w-12 flex-shrink-0 overflow-hidden rounded-control bg-surface-active">
                {record.image ? (
                  <Image
                    src={record.image.url}
                    alt={record.image.alt || record.name}
                    width={48}
                    height={48}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-ink-muted">
                    无图
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink">{record.name}</p>
                <p className="truncate text-xs text-ink-muted">{record.nameEn}</p>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="max-w-full">
                    <span className="min-w-0 truncate">{record.category.name}</span>
                  </Badge>
                  <DotBadge
                    color={
                      record.effectivePublished === false
                        ? "yellow"
                        : record.published
                          ? "green"
                          : "gray"
                    }
                  >
                    {record.effectivePublished === false
                      ? "分类隐藏"
                      : record.published
                        ? "已发布"
                        : "草稿"}
                  </DotBadge>
                  <DotBadge color={record.advisorAiEffective === true ? "primary" : "gray"}>
                    {record.advisorAiEffective === true
                      ? "AI 已开放"
                      : record.advisorAiEnabled
                        ? "AI 待生效"
                        : "AI 未开放"}
                  </DotBadge>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
              <div className="flex items-center gap-3 text-xs text-ink-muted">
                <span className="font-medium text-ink">{formatPrice(record.price)}</span>
                <span>排序 {record.order}</span>
              </div>
              <div className="flex items-center justify-end gap-1">
                {canWrite && (
                  <Tooltip content={record.published ? "取消发布" : "发布"} side="top">
                    <IconButton
                      label={record.published ? `取消发布 ${record.name}` : `发布 ${record.name}`}
                      onClick={() => requestTogglePublish(record)}
                      disabled={actionLoading !== null}
                    >
                      {record.published ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </IconButton>
                  </Tooltip>
                )}
                {canWrite && (
                  <Tooltip
                    content={record.advisorAiEnabled ? "关闭护肤顾问 AI" : "开放给护肤顾问 AI"}
                    side="top"
                  >
                    <IconButton
                      label={
                        record.advisorAiEnabled
                          ? `关闭 ${record.name} 的护肤顾问 AI`
                          : `开放 ${record.name} 给护肤顾问 AI`
                      }
                      onClick={() => void handleToggleAdvisorAi(record.id, record.advisorAiEnabled)}
                      disabled={actionLoading !== null}
                    >
                      <Sparkles
                        className={
                          record.advisorAiEnabled ? "h-4 w-4 text-brand-primary" : "h-4 w-4"
                        }
                      />
                    </IconButton>
                  </Tooltip>
                )}
                {canEdit && (
                  <Tooltip content="编辑" side="top">
                    <IconButton label={`编辑 ${record.name}`} href={editHref(record.id)}>
                      <Pencil className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
                {canDelete && (
                  <Tooltip content="删除" side="top">
                    <IconButton
                      label={`删除 ${record.name}`}
                      variant="danger"
                      onClick={() =>
                        setDeleteConfirm({ open: true, id: record.id, name: record.name })
                      }
                      disabled={actionLoading !== null}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>
        )}
        onSort={onSort}
        sortBy={sortBy}
        sortOrder={sortOrder}
        pagination={{
          page: pagination.page,
          pageSize: pagination.pageSize,
          total: pagination.total,
          onChange: onPageChange,
          onPageSizeChange,
        }}
      />

      {/* 下架确认对话框：已发布产品取消发布前必须确认 */}
      <ConfirmDialog
        open={publishConfirm.open}
        onClose={() => setPublishConfirm({ open: false })}
        onConfirm={handleConfirmUnpublish}
        title={publishConfirm.batch ? "批量取消发布" : "取消发布产品"}
        description={
          publishConfirm.batch
            ? `取消发布后，选中的 ${publishConfirm.count ?? selection.selectedCount} 个产品将立即从前台产品页、详情页与站点地图中隐藏，用户将无法访问。`
            : `取消发布后，"${publishConfirm.name}" 将立即从前台产品页、详情页与站点地图中隐藏，用户将无法访问。`
        }
        type="warning"
        confirmVariant="danger"
        confirmText="确认下架"
        loading={
          publishConfirm.batch ? actionLoading === "unpublish" : actionLoading === publishConfirm.id
        }
      />

      {/* 删除确认对话框 */}
      <ConfirmDialog
        open={deleteConfirm.open}
        onClose={() => {
          setDeleteConfirm({ open: false });
          setDeleteReason("");
        }}
        onConfirm={handleDelete}
        title={deleteConfirm.batch ? "批量删除产品" : "删除产品"}
        description={
          deleteConfirm.batch
            ? `确定要删除选中的 ${selection.selectedCount} 个产品吗？此操作不可恢复。`
            : `确定要删除产品"${deleteConfirm.name}"吗？此操作不可恢复。`
        }
        type="danger"
        confirmText="删除"
        confirmDisabled={deleteReason.trim().length < 2}
        loading={actionLoading === "delete"}
      >
        <Input
          label="删除原因 / 工单号（必填）"
          value={deleteReason}
          onChange={(event) => setDeleteReason(event.target.value)}
          maxLength={200}
          placeholder="例如：产品下架停售 / OPS-20261227-01"
        />
      </ConfirmDialog>
      {totpModal}
    </div>
  );
}
