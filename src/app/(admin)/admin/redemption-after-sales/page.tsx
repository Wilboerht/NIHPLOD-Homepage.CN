"use client";

/**
 * 兑换售后处理页
 * 审核售后、确认收到退货、执行退分、关闭售后。
 */
import { useEffect, useState } from "react";
import { Download, MoreHorizontal, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dropdown, type DropdownItem } from "@/components/ui/Dropdown";
import { Modal } from "@/components/ui/Modal";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { apiPost, ApiError } from "@/lib/api-client";
import { downloadFromUrl } from "@/lib/client-download";
import { formatDateTimeNumeric } from "@/lib/format";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";
import { useListQuery } from "@/hooks/useListQuery";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import {
  AdminHubTabs,
  AdminSearchInput,
  DataTable,
  DateRangeFilter,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  SegmentedControl,
  StatusBadge,
  type Column,
} from "@/components/admin";
import { ApprovalRequestAction } from "@/components/admin/ApprovalRequestAction";
import { RedemptionTimelineModal } from "@/components/admin/RedemptionTimelineModal";
import { APPROVAL_THRESHOLDS } from "@/lib/admin-approval-policy";
import { AFTER_SALES_QUEUE_STATUSES } from "@/lib/redemption-meta";
import { getStatusLabel } from "@/lib/admin-status";

type AfterSalesStatus =
  | "AFTER_SALES_REQUESTED"
  | "AFTER_SALES_APPROVED"
  | "RETURNING"
  | "RETURNED"
  | "AFTER_SALES_REJECTED"
  | "AFTER_SALES_CLOSED"
  | "REFUNDED";

/** 页面 tab：ACTIVE 为「待审核 + 退货中 + 待退款」聚合视图 */
type Status = AfterSalesStatus | "ACTIVE";

interface Item {
  id: string;
  productName: string;
  points: number;
  status: AfterSalesStatus;
  createdAt: string;
  afterSalesRequestedAt: string | null;
  afterSalesReason: string | null;
  afterSalesReviewNote: string | null;
  afterSalesApprovedAt: string | null;
  returnWaybillNo: string | null;
  returnCarrier: string | null;
  returnReceivedAt: string | null;
  refundedPoints: number;
  refundedAt: string | null;
  user: { id: string; phone: string; nickname: string | null; status: string };
}

interface ListData {
  redemptions: Item[];
  counts: Record<string, number>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

type ActionKind = "approve" | "reject" | "receive" | "refund" | "close";

interface ActionState {
  kind: ActionKind;
  item: Item;
  note: string;
  restockApproved: boolean;
}

const ACTION_TITLES: Record<ActionKind, string> = {
  approve: "通过售后申请",
  reject: "驳回售后申请",
  receive: "确认收到退货",
  refund: "执行售后退分",
  close: "关闭售后",
};

const ACTION_CONFIRM_LABELS: Record<ActionKind, string> = {
  approve: "确认通过",
  reject: "确认驳回",
  receive: "确认收货",
  refund: "确认退款",
  close: "确认关闭",
};

const TABS: { key: Status; label: string }[] = [
  { key: "ACTIVE", label: "处理中" },
  { key: "AFTER_SALES_REQUESTED", label: "待审核" },
  { key: "AFTER_SALES_APPROVED", label: "待寄回" },
  { key: "RETURNING", label: "退货中" },
  { key: "RETURNED", label: "待退款" },
  { key: "REFUNDED", label: "已退款" },
  { key: "AFTER_SALES_REJECTED", label: "已驳回" },
  { key: "AFTER_SALES_CLOSED", label: "已关闭" },
];

const columns: Column<Item>[] = [
  {
    key: "productName",
    title: "礼品 / 用户",
    width: "260px",
    render: (_, row) => (
      <div className="min-w-0">
        <p className="truncate font-medium text-ink">{row.productName}</p>
        <p className="truncate text-xs text-ink-muted">
          {row.user.nickname ?? row.user.phone} · {row.user.id}
        </p>
      </div>
    ),
  },
  {
    key: "status",
    title: "状态",
    width: "100px",
    render: (_, row) => (
      <StatusBadge
        domain="redemptionAfterSales"
        status={row.status}
        label={getStatusLabel("redemptionAfterSales", row.status)}
      />
    ),
  },
  {
    key: "points",
    title: "积分",
    width: "80px",
    align: "right",
    render: (_, row) => row.points,
  },
  {
    key: "afterSalesReason",
    title: "售后原因",
    width: "240px",
    render: (_, row) => (
      <span className="line-clamp-2 text-xs text-ink-secondary">
        {row.afterSalesReason ?? row.afterSalesReviewNote ?? "-"}
      </span>
    ),
  },
  {
    key: "returnWaybillNo",
    title: "退回运单",
    width: "140px",
    render: (_, row) => <span className="font-mono text-xs">{row.returnWaybillNo ?? "-"}</span>,
  },
  {
    key: "createdAt",
    title: "申请时间",
    width: "150px",
    render: (_, row) => (
      <span className="text-xs text-ink-muted">
        {formatDateTimeNumeric(row.afterSalesRequestedAt ?? row.createdAt)}
      </span>
    ),
  },
];

const EMPTY_AFTER_SALES: ListData["redemptions"] = [];

function AfterSalesContent() {
  const toast = useToast();
  const { get, getNumber, update } = useListQuery();
  const { can, role } = useAdminPermissions();
  const canReview = can("redemptions:after-sales");
  const canRefund = can("redemptions:cancel");
  const canRequestApproval = can("approvals:request");
  const isOwner = role === "owner";
  const [cumulativeRefundIds, setCumulativeRefundIds] = useState<Set<string>>(() => new Set());
  const { requireTotp, totpModal } = useTotpConfirm();
  const tabParam = get("status", "AFTER_SALES_REQUESTED");
  const tab: Status = TABS.some((item) => item.key === tabParam)
    ? (tabParam as Status)
    : "AFTER_SALES_REQUESTED";
  const page = getNumber("page", 1);
  const search = get("search");
  const dateFrom = get("dateFrom");
  const dateTo = get("dateTo");
  const [exporting, setExporting] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [action, setAction] = useState<ActionState | null>(null);
  const [submittingAction, setSubmittingAction] = useState(false);
  const [timelineId, setTimelineId] = useState<string | null>(null);

  const {
    data,
    loading,
    error,
    refresh: load,
  } = useAdminListQuery<ListData>({
    path: "/api/admin/point-redemptions",
    params: {
      page,
      pageSize: 20,
      status: tab,
      search: search || undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
    },
  });

  useEffect(() => {
    const totalPages = data?.pagination.totalPages ?? 0;
    if (totalPages > 0 && page > totalPages) {
      update({ page: String(totalPages) }, { replace: true, resetPage: false });
    }
  }, [data?.pagination.totalPages, page, update]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams({ status: tab });
      if (search) params.set("search", search);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);
      const url = `/api/admin/point-redemptions/export?${params.toString()}`;
      const filename = `point-redemptions-after-sales-${tab}.csv`;
      try {
        await downloadFromUrl(url, filename);
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await downloadFromUrl(url, filename);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "导出失败，请稍后重试");
    } finally {
      setExporting(false);
    }
  };

  const post = async (
    id: string,
    endpoint: "review" | "receive" | "refund" | "close",
    body: Record<string, unknown>
  ): Promise<boolean> => {
    setActingId(id);
    try {
      const run = () => apiPost(`/api/admin/point-redemptions/${id}/after-sales/${endpoint}`, body);
      try {
        await run();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return false;
        await run();
      }
      toast.success("操作成功");
      await load();
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      return true;
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "APPROVAL_REQUIRED" &&
        endpoint === "refund"
      ) {
        setCumulativeRefundIds((prev) => new Set(prev).add(id));
      }
      toast.error(error instanceof ApiError ? error.message : "操作失败");
      return false;
    } finally {
      setActingId(null);
    }
  };

  const openAction = (kind: ActionKind, item: Item) => {
    setAction({ kind, item, note: "", restockApproved: false });
  };

  const submitAction = async () => {
    if (!action) return;
    const note = action.note.trim();
    if (action.kind === "close" && note.length < 2) {
      toast.error("请填写至少 2 个字的关闭原因");
      return;
    }
    setSubmittingAction(true);
    const endpoint =
      action.kind === "approve" || action.kind === "reject"
        ? "review"
        : action.kind === "receive"
          ? "receive"
          : action.kind;
    const body =
      action.kind === "approve" || action.kind === "reject"
        ? { approve: action.kind === "approve", note: note || undefined }
        : action.kind === "receive"
          ? { restockApproved: action.restockApproved, note: note || undefined }
          : action.kind === "refund"
            ? { note: note || undefined }
            : { reason: note };
    const ok = await post(action.item.id, endpoint, body);
    setSubmittingAction(false);
    if (ok) setAction(null);
  };

  const renderActions = (item: Item) => {
    const items: DropdownItem[] = [];
    const canDirectRefund =
      canRefund && (isOwner || item.points < APPROVAL_THRESHOLDS.redemptionRefund);
    if (canReview) {
      if (item.status === "AFTER_SALES_REQUESTED") {
        items.push(
          {
            label: "通过售后",
            disabled: actingId === item.id,
            onClick: () => openAction("approve", item),
          },
          {
            label: "驳回售后",
            danger: true,
            disabled: actingId === item.id,
            onClick: () => openAction("reject", item),
          }
        );
      }
      if (item.status === "AFTER_SALES_APPROVED" || item.status === "RETURNING") {
        items.push({
          label: "确认收货",
          disabled: actingId === item.id,
          onClick: () => openAction("receive", item),
        });
      }
      if (item.status === "RETURNED" && canDirectRefund && !cumulativeRefundIds.has(item.id)) {
        items.push({
          label: "退款",
          disabled: actingId === item.id,
          onClick: () => openAction("refund", item),
        });
      }
      if (["AFTER_SALES_REQUESTED", "AFTER_SALES_APPROVED", "RETURNING"].includes(item.status)) {
        items.push({
          label: "关闭售后",
          danger: true,
          disabled: actingId === item.id,
          onClick: () => openAction("close", item),
        });
      }
    }

    const needsRefundApproval =
      canReview &&
      item.status === "RETURNED" &&
      canRequestApproval &&
      !isOwner &&
      (cumulativeRefundIds.has(item.id) ||
        (!canDirectRefund && item.points >= APPROVAL_THRESHOLDS.redemptionRefund));

    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={() => setTimelineId(item.id)}>
          详情
        </Button>
        {items.length > 0 && (
          <Dropdown
            trigger={
              <span className="inline-flex h-11 min-w-11 items-center justify-center rounded-control px-2 text-sm text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink sm:h-8 sm:min-w-8">
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">更多操作</span>
              </span>
            }
            items={items}
          />
        )}
        {needsRefundApproval && (
          <ApprovalRequestAction
            policyKey="redemption.refund"
            initialValues={{ redemptionId: item.id }}
            label="申请退分审批"
            variant="ghost"
            size="sm"
          />
        )}
      </div>
    );
  };

  const activeCount = AFTER_SALES_QUEUE_STATUSES.reduce(
    (sum, key) => sum + (data?.counts[key] ?? 0),
    0
  );

  return (
    <PageStack>
      <PageHeader
        title="兑换售后"
        description="审核售后、确认退货、执行退分；所有操作写审计，退分需 TOTP。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Download className="h-4 w-4" />}
              loading={exporting}
              onClick={() => void exportCsv()}
            >
              导出 CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={loading}
              onClick={() => void load()}
            >
              刷新
            </Button>
          </div>
        }
      />

      <AdminHubTabs section="points" />

      <PanelCard padding="sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <SegmentedControl
            ariaLabel="按售后状态筛选"
            value={tab}
            onChange={(next) => update({ status: next, page: null })}
            options={TABS.map((item) => ({
              value: item.key,
              label: item.label,
              count: item.key === "ACTIVE" ? activeCount : (data?.counts[item.key] ?? 0),
            }))}
          />
          <div className="flex w-full flex-col gap-2 sm:flex-row lg:ml-auto lg:w-auto">
            <AdminSearchInput
              value={search}
              onCommit={(next) => update({ search: next || null, page: null }, { replace: true })}
              ariaLabel="搜索手机号、昵称或产品名"
              placeholder="搜索手机号 / 昵称 / 产品名"
              className="lg:w-72"
            />
            <DateRangeFilter
              from={dateFrom}
              to={dateTo}
              onChange={({ from, to }) =>
                update({ dateFrom: from || null, dateTo: to || null, page: null })
              }
            />
          </div>
        </div>
      </PanelCard>

      <DataTable
        columns={[
          ...columns,
          {
            key: "actions",
            title: "操作",
            width: "260px",
            align: "right",
            render: (_, item) => renderActions(item),
          },
        ]}
        data={Array.isArray(data?.redemptions) ? data.redemptions : EMPTY_AFTER_SALES}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        rowKey="id"
        density="compact"
        emptyText="当前状态下暂无售后记录"
        minWidth="1100px"
        pagination={
          data
            ? {
                page: data.pagination.page,
                pageSize: data.pagination.pageSize,
                total: data.pagination.total,
                onChange: (nextPage) => update({ page: String(nextPage) }, { resetPage: false }),
              }
            : undefined
        }
        mobileCard={(item) => (
          <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{item.productName}</span>
              <StatusBadge
                domain="redemptionAfterSales"
                status={item.status}
                label={getStatusLabel("redemptionAfterSales", item.status)}
              />
            </div>
            <p className="text-xs text-ink-muted">
              {item.user.nickname ?? item.user.phone} · {formatDateTimeNumeric(item.createdAt)}
            </p>
            <p className="text-xs text-ink-muted">{item.afterSalesReason ?? "-"}</p>
            <p className="text-xs text-ink-muted">积分：{item.points}</p>
            {renderActions(item)}
          </div>
        )}
      />

      <Modal
        open={!!action}
        onClose={() => {
          if (!submittingAction) setAction(null);
        }}
        title={action ? ACTION_TITLES[action.kind] : ""}
        size="md"
        closeOnBackdrop={!submittingAction}
      >
        {action && (
          <div className="space-y-4">
            <div className="rounded-control bg-surface-muted px-3 py-2 text-sm text-ink-secondary">
              {action.item.productName} · {action.item.points} 积分
              {action.kind === "refund" ? " · 确认后积分将退回用户" : ""}
            </div>
            {action.kind === "receive" && (
              <Checkbox
                checked={action.restockApproved}
                onChange={(checked) =>
                  setAction((current) =>
                    current ? { ...current, restockApproved: checked } : current
                  )
                }
                label="可二次销售并回补库存"
                description="仅在商品验收合格、可再次销售时勾选；不勾选则不回补库存。"
              />
            )}
            <Textarea
              label={
                action.kind === "close"
                  ? "关闭原因"
                  : action.kind === "reject"
                    ? "驳回原因"
                    : action.kind === "refund"
                      ? "退款备注"
                      : "备注"
              }
              value={action.note}
              onChange={(event) =>
                setAction((current) =>
                  current ? { ...current, note: event.target.value } : current
                )
              }
              required={action.kind === "close"}
              maxLength={200}
              placeholder={action.kind === "close" ? "至少 2 个字" : "选填"}
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={submittingAction}
                onClick={() => setAction(null)}
              >
                取消
              </Button>
              <Button
                size="sm"
                loading={submittingAction}
                disabled={actingId === action.item.id}
                onClick={() => void submitAction()}
              >
                {ACTION_CONFIRM_LABELS[action.kind]}
              </Button>
            </div>
          </div>
        )}
      </Modal>
      <RedemptionTimelineModal redemptionId={timelineId} onClose={() => setTimelineId(null)} />
      {totpModal}
    </PageStack>
  );
}

export default function RedemptionAfterSalesPage() {
  return (
    <RequirePermission permission="redemptions:after-sales">
      <AfterSalesContent />
    </RequirePermission>
  );
}
