"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, Clock, Copy, Plus, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Empty } from "@/components/ui/Empty";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pagination } from "@/components/ui/Pagination";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { ApprovalRequestDialog } from "@/components/admin/ApprovalRequestDialog";
import {
  AdminSearchInput,
  Alert,
  CardListSkeleton,
  CollapsiblePanel,
  DateRangeFilter,
  DescriptionItem,
  DescriptionList,
  ErrorState,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  StatusBadge,
} from "@/components/admin";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { formatDateTimeSeconds } from "@/lib/format";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useFreshTotpConfirm } from "@/hooks/useFreshTotpConfirm";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useUrlDetail } from "@/hooks/useUrlDetail";
import { APPROVAL_POLICIES, type ApprovalPolicyKey } from "@/lib/admin-approval-policy";
import { getStatusLabel } from "@/lib/admin-status";
import { buildApprovalSummary } from "@/lib/approval-summary";

interface ApprovalItem {
  id: string;
  policyKey: string;
  action: string;
  executionMode: "AUTO" | "REQUESTER";
  targetType: string;
  targetId: string | null;
  targetLabel: string | null;
  targetSnapshot: Record<string, unknown> | null;
  payload: Record<string, unknown>;
  reason: string;
  requesterId: string;
  requesterEmail: string | null;
  requesterName: string | null;
  requesterRole: string;
  status: string;
  approverId: string | null;
  approverEmail: string | null;
  approverName: string | null;
  approvedAt: string | null;
  approvalTotpVerifiedAt: string | null;
  decisionNote: string | null;
  executionResult: Record<string, unknown> | null;
  executedAt: string | null;
  error: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

interface ListResponse {
  items: ApprovalItem[];
  counts?: Record<string, number>;
  expiringSoonCount?: number;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

const APPROVAL_STATUSES = [
  "PENDING",
  "APPROVED",
  "EXECUTING",
  "EXECUTED",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "EXECUTION_FAILED",
  "STALE",
] as const;

const STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  ...APPROVAL_STATUSES.map((value) => ({
    value,
    label: getStatusLabel("approval", value),
  })),
];

function policyLabel(item: ApprovalItem): string {
  return APPROVAL_POLICIES[item.policyKey as ApprovalPolicyKey]?.label ?? item.policyKey;
}

function actorName(name: string | null, email: string | null, fallback: string): string {
  return name || email || fallback;
}

export default function ApprovalsPage() {
  return (
    <RequirePermission permissions={["approvals:request", "approvals:review"]}>
      <ApprovalsContent />
    </RequirePermission>
  );
}

function ApprovalsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { can, id: currentAdminId, role } = useAdminPermissions();
  const canReview = role === "owner" && can("approvals:review");
  const { requireFreshTotp, freshTotpModal } = useFreshTotpConfirm();

  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const status = searchParams.get("status") || "";
  const policyKey = searchParams.get("policyKey") || "";
  const requesterSearch = searchParams.get("requesterSearch") || "";
  const dateFrom = searchParams.get("dateFrom") || "";
  const dateTo = searchParams.get("dateTo") || "";
  const expiringSoon = searchParams.get("expiring") === "1";

  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [expiringSoonCount, setExpiringSoonCount] = useState(0);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 0,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [selected, setSelected] = useState<ApprovalItem | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [note, setNote] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [secretSaved, setSecretSaved] = useState(false);
  const [secretOpen, setSecretOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const {
    value: approvalParam,
    open: openApprovalUrl,
    close: closeApprovalUrl,
  } = useUrlDetail("approval");
  const openApproval = (item: ApprovalItem) => {
    setSelected(item);
    openApprovalUrl(item.id);
  };
  const closeApproval = () => {
    setSelected(null);
    closeApprovalUrl();
  };
  useEffect(() => {
    if (!approvalParam) {
      // 浏览器返回/直接删除 URL 参数时同步关闭抽屉
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelected((prev) => (prev ? null : prev));
      return;
    }
    let cancelled = false;
    apiGet<ApprovalItem>(`/api/admin/approvals/${approvalParam}`)
      .then((data) => {
        if (!cancelled) setSelected(data);
      })
      .catch(() => {
        if (!cancelled) toast.error("加载审批详情失败");
      });
    return () => {
      cancelled = true;
    };
  }, [approvalParam, toast]);

  const takeLatest = useLatestRequest();
  const fetchItems = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    try {
      const data = await apiGet<ListResponse>("/api/admin/approvals", {
        page,
        pageSize: 20,
        status: status || undefined,
        policyKey: policyKey || undefined,
        requesterSearch: requesterSearch || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        expiringSoon: expiringSoon ? "1" : undefined,
      });
      if (!isLatest()) return;
      setItems(data.items);
      setCounts(data.counts ?? {});
      setExpiringSoonCount(data.expiringSoonCount ?? 0);
      setPagination(data.pagination);
      setLoadError(false);
    } catch (error) {
      if (!isLatest()) return;
      setLoadError(true);
      toast.error(error instanceof Error ? error.message : "加载审批申请失败");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [dateFrom, dateTo, expiringSoon, page, policyKey, requesterSearch, status, takeLatest, toast]);

  useEffect(() => {
    deferInEffect(fetchItems);
  }, [fetchItems]);

  const updateParams = (next: Record<string, string>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(next).forEach(([key, value]) => {
      if (value) params.set(key, value);
      else params.delete(key);
    });
    if (!next.page) params.set("page", "1");
    router.push(`/admin/approvals?${params.toString()}`);
  };

  const isRequester = selected?.requesterId === currentAdminId;
  const approvalSummary = useMemo(
    () =>
      selected
        ? buildApprovalSummary({
            policyKey: selected.policyKey,
            payload: selected.payload as Record<string, unknown> | null,
            targetSnapshot: selected.targetSnapshot,
            targetLabel: selected.targetLabel,
          })
        : null,
    [selected]
  );
  const displayPayload = useMemo(() => {
    const payload = selected?.payload;
    if (!payload) return payload;
    // Excel 导入预览令牌可能很大，审批页只展示摘要，避免整段密文占用 DOM
    if (typeof payload.previewToken === "string") {
      return { ...payload, previewToken: "（加密预览令牌已隐藏）" };
    }
    return payload;
  }, [selected?.payload]);
  const requesterPermission = selected?.targetSnapshot?.requesterPermission as
    { actionPermission?: string; hadActionPermission?: boolean } | undefined;
  const lacksActionPermission =
    selected?.status === "PENDING" && requesterPermission?.hadActionPermission === false;
  const canRetry =
    selected?.status === "EXECUTION_FAILED" &&
    (selected.executionMode === "AUTO" ? canReview : Boolean(isRequester));

  const refreshSelected = async (id: string) => {
    try {
      const data = await apiGet<ApprovalItem>(`/api/admin/approvals/${id}`);
      setSelected(data);
    } catch {
      // list refresh below is enough
    }
  };

  const handleDecision = async (kind: "approve" | "reject") => {
    if (!selected) return;
    if (kind === "reject" && note.trim().length < 2) {
      toast.error("请填写拒绝原因");
      return;
    }
    const code = await requireFreshTotp(
      kind === "approve"
        ? "通过后系统将执行该操作；请输入一次性验证码确认"
        : "拒绝该申请需要一次性验证码确认"
    );
    if (!code) return;

    setActionLoading(kind);
    try {
      const data = await apiPost<{
        request: ApprovalItem | null;
        execution: {
          ok: boolean;
          status: string;
          error?: string;
          secret?: string | null;
        } | null;
      }>(
        `/api/admin/approvals/${selected.id}/${kind}`,
        {
          totpCode: code,
          note: note.trim() || undefined,
        },
        // 审批通过可能同步执行 Excel 导入（最多数百行），需与服务端 maxDuration 对齐
        { timeoutMs: 150000 }
      );
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      if (data.execution && !data.execution.ok) {
        toast.error(data.execution.error || "审批已通过，但执行失败");
      } else if (kind === "approve" && data.execution?.secret) {
        setSecret(data.execution.secret);
        setSecretSaved(false);
        setSecretOpen(true);
        toast.success("审批已通过，恢复码已生成");
      } else {
        toast.success(kind === "approve" ? "审批已通过" : "申请已拒绝");
      }
      setNote("");
      setRiskAcknowledged(false);
      await fetchItems();
      if (data.request) {
        await refreshSelected(data.request.id);
      } else {
        closeApproval();
      }
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "TIMEOUT" || error.code === "NETWORK_ERROR")
      ) {
        // 服务端可能仍在执行：刷新而不是提示用户重复提交
        toast.error("请求超时，审批可能已成功，正在刷新状态");
        await fetchItems();
        if (selected.id) await refreshSelected(selected.id);
      } else {
        toast.error(error instanceof ApiError ? error.message : "审批操作失败");
      }
    } finally {
      setActionLoading(null);
    }
  };

  const handleCancel = async () => {
    if (!selected) return;
    setActionLoading("cancel");
    try {
      await apiPost(`/api/admin/approvals/${selected.id}/cancel`);
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      toast.success("申请已撤回");
      closeApproval();
      await fetchItems();
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "撤回失败");
    } finally {
      setActionLoading(null);
    }
  };

  const handleExecute = async () => {
    if (!selected) return;
    const code = await requireFreshTotp("执行审批并领取一次性密钥需要验证身份");
    if (!code) return;

    setActionLoading("execute");
    try {
      const data = await apiPost<{
        secret: string | null;
        execution: { ok: boolean; status: string; error?: string };
      }>(`/api/admin/approvals/${selected.id}/execute`, { totpCode: code }, { timeoutMs: 150000 });
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      if (data.secret) {
        setSecret(data.secret);
        setSecretSaved(false);
        setSecretOpen(true);
      } else if (!data.execution.ok) {
        toast.error(data.execution.error || "执行失败");
      } else {
        toast.success("执行完成");
      }
      await fetchItems();
      await refreshSelected(selected.id);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "TIMEOUT" || error.code === "NETWORK_ERROR")
      ) {
        toast.error("请求超时，操作可能已成功，正在刷新状态");
        await fetchItems();
        if (selected.id) await refreshSelected(selected.id);
      } else {
        toast.error(error instanceof ApiError ? error.message : "执行失败");
      }
    } finally {
      setActionLoading(null);
    }
  };

  const handleRetry = async () => {
    if (!selected) return;
    const code = await requireFreshTotp("重试将再次执行该审批操作，请输入一次性验证码确认");
    if (!code) return;

    setActionLoading("retry");
    try {
      const data = await apiPost<{
        secret: string | null;
        execution: { ok: boolean; status: string; error?: string };
      }>(`/api/admin/approvals/${selected.id}/retry`, { totpCode: code }, { timeoutMs: 150000 });
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      if (data.secret) {
        setSecret(data.secret);
        setSecretSaved(false);
        setSecretOpen(true);
      } else if (!data.execution.ok) {
        toast.error(data.execution.error || "重试执行失败");
      } else {
        toast.success("重试执行完成");
      }
      await fetchItems();
      await refreshSelected(selected.id);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "TIMEOUT" || error.code === "NETWORK_ERROR")
      ) {
        toast.error("请求超时，重试可能已成功，正在刷新状态");
        await fetchItems();
        if (selected.id) await refreshSelected(selected.id);
      } else {
        toast.error(error instanceof ApiError ? error.message : "重试失败");
      }
    } finally {
      setActionLoading(null);
    }
  };

  const copySecret = async () => {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      toast.success("已复制");
    } catch {
      toast.error("复制失败，请手动选择复制");
    }
  };

  const statusTabs = STATUS_OPTIONS.map((option) =>
    option.value
      ? { ...option, label: `${option.label} (${counts[option.value] ?? 0})` }
      : { ...option, label: `全部状态 (${Object.values(counts).reduce((sum, n) => sum + n, 0)})` }
  );

  return (
    <PageStack>
      <PageHeader
        title="审批中心"
        description="非 owner 发起的高风险操作，经 owner 审批后执行或由申请人领取一次性密钥"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {role !== "owner" && can("approvals:request") && (
              <Button
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => setRequestOpen(true)}
              >
                发起审批
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={fetchItems}
            >
              刷新
            </Button>
          </div>
        }
      />

      <PanelCard padding="sm">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="w-full sm:w-48">
            <Select
              aria-label="按状态筛选"
              options={statusTabs}
              value={status}
              onChange={(event) => updateParams({ status: event.target.value })}
            />
          </div>
          <div className="w-full sm:w-52">
            <Select
              aria-label="按审批类型筛选"
              value={policyKey}
              onChange={(event) => updateParams({ policyKey: event.target.value })}
              options={[
                { value: "", label: "全部审批类型" },
                ...Object.entries(APPROVAL_POLICIES).map(([key, policy]) => ({
                  value: key,
                  label: policy.label,
                })),
              ]}
            />
          </div>
          <AdminSearchInput
            value={requesterSearch}
            onCommit={(next) => updateParams({ requesterSearch: next })}
            ariaLabel="搜索申请人"
            placeholder="申请人姓名 / 邮箱 / ID"
            className="xl:max-w-xs"
          />
          <DateRangeFilter
            from={dateFrom}
            to={dateTo}
            onChange={({ from, to }) => updateParams({ dateFrom: from, dateTo: to })}
          />
          <Button
            variant={expiringSoon ? "primary" : "outline"}
            size="sm"
            onClick={() =>
              updateParams(
                expiringSoon ? { expiring: "", status: "" } : { expiring: "1", status: "PENDING" }
              )
            }
          >
            2 小时内过期{expiringSoonCount > 0 ? ` (${expiringSoonCount})` : ""}
          </Button>
        </div>
      </PanelCard>

      {loadError ? (
        <ErrorState
          title="审批申请加载失败"
          action={
            <Button variant="outline" size="sm" onClick={fetchItems}>
              重试
            </Button>
          }
        />
      ) : loading ? (
        <CardListSkeleton count={4} />
      ) : items.length === 0 ? (
        <PanelCard padding="none">
          <Empty
            title="暂无审批申请"
            description="达到审批条件的操作会出现在这里"
            className="py-12"
          />
        </PanelCard>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  openApproval(item);
                  setNote("");
                  setRiskAcknowledged(false);
                }}
                className="w-full rounded-card border border-line bg-surface p-4 text-left transition-colors hover:border-brand-primary/30 hover:bg-brand-primary/5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-ink">{policyLabel(item)}</span>
                  <StatusBadge domain="approval" status={item.status} />
                  <Badge variant="secondary">
                    {item.executionMode === "AUTO" ? "自动执行" : "申请人执行"}
                  </Badge>
                </div>
                <div className="mt-2 grid gap-x-4 gap-y-1 text-xs text-ink-muted sm:grid-cols-2 lg:grid-cols-4">
                  <span className="truncate">
                    申请人：{actorName(item.requesterName, item.requesterEmail, item.requesterId)}
                  </span>
                  <span className="truncate">对象：{item.targetLabel || item.targetId || "-"}</span>
                  <span>创建：{formatDateTimeSeconds(item.createdAt)}</span>
                  <span>过期：{formatDateTimeSeconds(item.expiresAt)}</span>
                </div>
                <p className="mt-2 line-clamp-2 text-xs text-ink-muted">{item.reason}</p>
                <div className="mt-2 flex items-center gap-1 text-xs text-brand-primary">
                  <Clock className="h-3.5 w-3.5" />
                  查看详情与操作
                </div>
              </button>
            );
          })}
        </div>
      )}

      {pagination.total > 0 && (
        <div className="flex justify-center">
          <Pagination
            page={pagination.page}
            pageSize={pagination.pageSize}
            total={pagination.total}
            onChange={(nextPage) => updateParams({ page: String(nextPage) })}
          />
        </div>
      )}

      <Modal
        open={!!selected}
        onClose={() => {
          if (!actionLoading) closeApproval();
        }}
        title="审批详情"
        size="xl"
        variant="drawer"
        drawerStyle="floating"
        mobileFullScreen
        closeGuard={() => !actionLoading}
      >
        {selected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-base font-medium text-ink">{policyLabel(selected)}</span>
              <StatusBadge domain="approval" status={selected.status} />
              <Badge variant="secondary">
                {selected.executionMode === "AUTO" ? "自动执行" : "申请人执行"}
              </Badge>
            </div>

            <DescriptionList>
              <DescriptionItem label="申请人">
                {actorName(selected.requesterName, selected.requesterEmail, selected.requesterId)}
                <span className="mt-0.5 block text-xs text-ink-muted">
                  {selected.requesterRole}
                </span>
              </DescriptionItem>
              <DescriptionItem label={selected.status === "REJECTED" ? "处理人" : "审批人"}>
                {selected.approverId
                  ? actorName(selected.approverName, selected.approverEmail, selected.approverId)
                  : "待审批"}
                {selected.approvedAt && (
                  <span className="mt-0.5 block text-xs text-ink-muted">
                    {selected.status === "REJECTED" ? "处理 " : ""}
                    {formatDateTimeSeconds(selected.approvedAt)}
                  </span>
                )}
              </DescriptionItem>
              <DescriptionItem label="对象">
                {selected.targetLabel || selected.targetId || "-"}
              </DescriptionItem>
              <DescriptionItem label="时间">
                创建 {formatDateTimeSeconds(selected.createdAt)}
                <span className="mt-0.5 block text-xs text-ink-muted">
                  过期 {formatDateTimeSeconds(selected.expiresAt)}
                </span>
              </DescriptionItem>
            </DescriptionList>

            <div>
              <p className="mb-1 text-xs font-medium text-ink-muted">申请原因</p>
              <p className="rounded-control bg-surface-muted p-3 text-sm text-ink-secondary">
                {selected.reason}
              </p>
            </div>

            {approvalSummary && (
              <PanelCard tone="muted" padding="sm">
                <p className="mb-2 text-xs font-medium text-ink-muted">操作摘要</p>
                <DescriptionList density="compact">
                  {approvalSummary.fields.map((field) => (
                    <DescriptionItem key={field.label} label={field.label}>
                      {field.value}
                    </DescriptionItem>
                  ))}
                </DescriptionList>
                {approvalSummary.riskNotes.length > 0 && (
                  <Alert tone="warning" density="sm" className="mt-3">
                    <ul className="space-y-1">
                      {approvalSummary.riskNotes.map((risk) => (
                        <li key={risk}>{risk}</li>
                      ))}
                    </ul>
                  </Alert>
                )}
              </PanelCard>
            )}

            <CollapsiblePanel title="技术详情" summary="原始参数与目标快照">
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <p className="mb-1 text-xs font-medium text-ink-muted">申请参数</p>
                  <pre className="max-h-52 overflow-auto rounded-control border border-line bg-surface-subtle p-3 text-xs">
                    {JSON.stringify(displayPayload, null, 2)}
                  </pre>
                </div>
                <div>
                  <p className="mb-1 text-xs font-medium text-ink-muted">目标快照</p>
                  <pre className="max-h-52 overflow-auto rounded-control border border-line bg-surface-subtle p-3 text-xs">
                    {JSON.stringify(selected.targetSnapshot, null, 2)}
                  </pre>
                </div>
              </div>
            </CollapsiblePanel>

            {selected.decisionNote && (
              <div>
                <p className="mb-1 text-xs font-medium text-ink-muted">审批备注</p>
                <p className="rounded-control bg-surface-muted p-3 text-sm text-ink">
                  {selected.decisionNote}
                </p>
              </div>
            )}

            {selected.executionResult && (
              <div>
                <p className="mb-1 text-xs font-medium text-ink-muted">执行结果</p>
                <pre className="max-h-40 overflow-auto rounded-control border border-line bg-surface-subtle p-3 text-xs">
                  {JSON.stringify(selected.executionResult, null, 2)}
                </pre>
              </div>
            )}

            {selected.error && <Alert tone="danger">{selected.error}</Alert>}

            {canReview && selected.status === "PENDING" && (
              <PanelCard tone="warning" padding="sm" className="space-y-3">
                <p className="flex items-center gap-1.5 text-sm font-medium text-status-warning-strong">
                  <ShieldCheck className="h-4 w-4" />
                  审批操作
                </p>
                {lacksActionPermission && (
                  <Alert tone="danger" density="sm">
                    <p className="font-medium">
                      申请人原本不具备该动作权限：{requesterPermission?.actionPermission}
                    </p>
                    <p className="mt-1">
                      批准后将以你的身份代其执行该操作。请先核对申请原因、目标与参数。
                    </p>
                  </Alert>
                )}
                {selected.policyKey === "totp.recovery.issue" && (
                  <Alert tone="warning" density="sm">
                    恢复码只显示给审批人。批准后请通过安全渠道交付给目标管理员本人，不要交给申请人。
                  </Alert>
                )}
                <Textarea
                  label="审批备注"
                  placeholder="通过可选填；拒绝必须填写原因"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={3}
                />
                {lacksActionPermission && (
                  <label className="flex items-start gap-2 text-xs text-status-danger-strong">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={riskAcknowledged}
                      onChange={(event) => setRiskAcknowledged(event.target.checked)}
                    />
                    <span>
                      我确认申请人原本不具备 {requesterPermission?.actionPermission || "该动作"}{" "}
                      权限，仍批准代其执行
                    </span>
                  </label>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="danger-outline"
                    size="sm"
                    leftIcon={<XCircle className="h-4 w-4" />}
                    loading={actionLoading === "reject"}
                    onClick={() => void handleDecision("reject")}
                  >
                    拒绝
                  </Button>
                  <Button
                    size="sm"
                    leftIcon={<CheckCircle2 className="h-4 w-4" />}
                    loading={actionLoading === "approve"}
                    disabled={lacksActionPermission && !riskAcknowledged}
                    onClick={() => void handleDecision("approve")}
                  >
                    通过
                  </Button>
                </div>
              </PanelCard>
            )}

            {isRequester && selected.status === "PENDING" && (
              <div className="flex justify-end">
                <Button
                  variant="outline"
                  size="sm"
                  loading={actionLoading === "cancel"}
                  onClick={() => setCancelConfirmOpen(true)}
                >
                  撤回申请
                </Button>
              </div>
            )}

            {isRequester &&
              selected.status === "APPROVED" &&
              selected.executionMode === "REQUESTER" && (
                <PanelCard tone="success" padding="sm">
                  <p className="text-sm text-status-success-strong">
                    owner 已通过。执行后一次性密钥只显示一次，请准备好接收方。
                  </p>
                  <div className="mt-2 flex justify-end">
                    <Button
                      size="sm"
                      loading={actionLoading === "execute"}
                      onClick={() => void handleExecute()}
                    >
                      执行并领取密钥
                    </Button>
                  </div>
                </PanelCard>
              )}

            {canRetry && (
              <PanelCard tone="danger" padding="sm">
                <p className="text-sm text-status-danger-strong">上次执行失败，可重新执行。</p>
                {selected.error && (
                  <p className="mt-1 break-all text-xs text-status-danger-strong">
                    {selected.error}
                  </p>
                )}
                <div className="mt-2 flex justify-end">
                  <Button
                    variant="danger-outline"
                    size="sm"
                    loading={actionLoading === "retry"}
                    onClick={() => void handleRetry()}
                  >
                    重试执行
                  </Button>
                </div>
              </PanelCard>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={secretOpen}
        onClose={() => {
          if (secretSaved) {
            setSecretOpen(false);
            setSecret(null);
          }
        }}
        title="一次性密钥"
        size="md"
        closeOnBackdrop={false}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Checkbox
              className="w-auto"
              checked={secretSaved}
              onChange={setSecretSaved}
              label="我已安全保存，关闭后无法再次查看"
            />
            <Button
              size="sm"
              disabled={!secretSaved}
              onClick={() => {
                setSecretOpen(false);
                setSecret(null);
              }}
            >
              关闭
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-status-warning-strong">
            该密钥只显示一次，不会写入数据库或审计日志。关闭后只能重新发起申请。
            请通过安全渠道交付给目标管理员本人，不要交给申请人。
          </p>
          <pre className="break-all rounded-control border border-line bg-surface-muted p-3 text-sm">
            {secret}
          </pre>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Copy className="h-4 w-4" />}
            onClick={() => void copySecret()}
          >
            复制密钥
          </Button>
        </div>
      </Modal>

      {requestOpen && (
        <ApprovalRequestDialog open onClose={() => setRequestOpen(false)} onCreated={fetchItems} />
      )}

      <ConfirmDialog
        open={cancelConfirmOpen}
        onClose={() => setCancelConfirmOpen(false)}
        onConfirm={async () => {
          setCancelConfirmOpen(false);
          await handleCancel();
        }}
        type="danger"
        title="撤回审批申请"
        description="撤回后本次申请将失效，如需继续操作需重新发起申请。确定撤回吗？"
        confirmText="确认撤回"
        loading={actionLoading === "cancel"}
      />

      {freshTotpModal}
    </PageStack>
  );
}
