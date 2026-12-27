"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FileCheck2, Maximize2, Plus, RefreshCw } from "lucide-react";
import { apiGet, apiPost, apiRequest, getApiErrorMessage } from "@/lib/api-client";
import { getStatusLabel } from "@/lib/admin-status";
import { downloadFromUrl } from "@/lib/client-download";
import { formatDateTime } from "@/lib/format";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useAdminListQuery } from "@/hooks/useAdminListQuery";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { PageHeader } from "@/components/admin/PageHeader";
import { AdminSearchInput } from "@/components/admin/AdminSearchInput";
import { AdminHubTabs } from "@/components/admin/AdminHubTabs";
import { PanelCard } from "@/components/admin/PanelCard";
import {
  DataTable,
  DescriptionItem,
  DescriptionList,
  PageStack,
  RequirePermission,
  StatusBadge,
  type Column,
} from "@/components/admin";
import { Skeleton } from "@/components/ui/Skeleton";
import { BaCertificateChannelPicker } from "@/components/admin/BaCertificateChannelPicker";
import { BaCertificateSealField } from "@/components/admin/BaCertificateSealField";
import {
  BaCertificateIssueDialog,
  type BaCertificateIssueResult,
} from "@/components/admin/BaCertificateIssueDialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { useListQuery } from "@/hooks/useListQuery";
import { useUrlDetail } from "@/hooks/useUrlDetail";
import { useSensitiveReveal } from "@/hooks/useSensitiveReveal";
import { useToast } from "@/components/ui/Toast";
import {
  DEFAULT_BA_CERTIFICATE_CHANNELS,
  DEFAULT_BA_SCOPE_TEXT,
  extractBaScopePlatforms,
  parseBaScopeChannelSelection,
  type BaCertificateDetail,
  type BaCertificateDraft,
  type BaCertificateListItem,
  type BaCertificateListData,
  type BaCertificateMeta,
} from "@/lib/ba-certificates";

const ACTION_META = {
  reject: {
    title: "拒绝证书",
    label: "拒绝原因",
    placeholder: "请说明拒绝原因，将同步给提报人",
    confirmText: "确认拒绝",
  },
  revoke: {
    title: "吊销证书",
    label: "吊销原因",
    placeholder: "请说明吊销原因，将写入审计日志",
    confirmText: "确认吊销",
  },
  delete: {
    title: "删除证书",
    label: "删除原因",
    placeholder: "请说明删除原因，此操作不可恢复",
    confirmText: "确认删除",
  },
} as const;

const EMPTY_CERTIFICATES: BaCertificateListItem[] = [];

const EMPTY_DRAFT: BaCertificateDraft = {
  companyName: "",
  shopName: "",
  phone: "",
  scopeText: "",
  startDate: "",
  endDate: "",
  sealImage: "",
};

function dateToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function dateInOneMonth(): string {
  const now = new Date();
  now.setMonth(now.getMonth() + 1);
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function CertificatesContent() {
  const toast = useToast();
  const { can } = useAdminPermissions();
  const { requireTotp, totpModal } = useTotpConfirm();
  const { get, getNumber, update } = useListQuery();
  const page = getNumber("page", 1);
  const statusParam = get("status", "ALL");
  const status = [
    "ALL",
    "PENDING",
    "ISSUED",
    "UPCOMING",
    "EXPIRED",
    "REVOKED",
    "REJECTED",
  ].includes(statusParam)
    ? statusParam
    : "ALL";
  const search = get("search");
  const {
    value: certificateParam,
    open: openCertificateUrl,
    close: closeCertificateUrl,
  } = useUrlDetail("certificate");
  const [meta, setMeta] = useState<BaCertificateMeta | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formMode, setFormMode] = useState<"submit" | "issue">("submit");
  const [draft, setDraft] = useState<BaCertificateDraft>(EMPTY_DRAFT);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewImageState, setPreviewImageState] = useState<"loading" | "loaded" | "error">(
    "loading"
  );
  const [detail, setDetail] = useState<BaCertificateDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [revealingPhone, setRevealingPhone] = useState(false);
  const [detailImageState, setDetailImageState] = useState<"loading" | "loaded" | "error">(
    "loading"
  );
  const [detailImageRetryKey, setDetailImageRetryKey] = useState(0);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [actionDialog, setActionDialog] = useState<{
    action: "reject" | "revoke" | "delete";
    reason: string;
  } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [sealUploading, setSealUploading] = useState(false);
  const [sealFieldSessionKey, setSealFieldSessionKey] = useState(0);
  const [previewStale, setPreviewStale] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueCertificate, setIssueCertificate] = useState<BaCertificateListItem | null>(null);
  const [issueSessionKey, setIssueSessionKey] = useState(0);
  const previewRequestRef = useRef(0);
  const previewInFlightRef = useRef(false);
  const submitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const detailLoadingRef = useRef<string | null>(null);
  const phoneReveal = useSensitiveReveal();

  const pageSize = 20;
  const channels = useMemo(
    () => (meta?.channels?.length ? meta.channels : [...DEFAULT_BA_CERTIFICATE_CHANNELS]),
    [meta]
  );

  // 详情抽屉通过 ?certificate= 控制，只属于页面局部状态；
  // 不能让它的 URL 变化导致 update/load 身份变化并重新拉取列表。
  const updateRef = useRef(update);
  useEffect(() => {
    updateRef.current = update;
  }, [update]);

  const {
    data,
    loading,
    error,
    refresh: load,
  } = useAdminListQuery<BaCertificateListData>({
    path: "/api/admin/subsites/ba/certificates",
    params: { page, pageSize, status, q: search || undefined },
    fallbackErrorMessage: "加载证书失败",
  });
  const items = useMemo(
    () => (Array.isArray(data?.items) ? data.items : EMPTY_CERTIFICATES),
    [data]
  );
  const total = typeof data?.total === "number" ? data.total : 0;

  useEffect(() => {
    if (!data) return;
    const nextTotalPages = Math.max(1, Math.ceil(total / pageSize));
    if (page > nextTotalPages) {
      updateRef.current({ page: String(nextTotalPages) }, { replace: true, resetPage: false });
    }
  }, [data, page, pageSize, total]);

  useEffect(() => {
    apiGet<BaCertificateMeta>("/api/admin/subsites/ba/certificates/meta")
      .then((data) => {
        setMeta(data);
        setDraft((current) => ({
          ...current,
          scopeText: current.scopeText || data.defaultScopeText,
          startDate: current.startDate || dateToday(),
        }));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const canIssue = can("ba:certificates:issue");
  const canSubmit = can("ba:certificates:submit");

  const withStepUp = async <T,>(action: () => Promise<T>): Promise<T | null> => {
    try {
      return await action();
    } catch (err) {
      if (!isTotpRequired(err)) throw err;
      const verified = await requireTotp();
      if (!verified) return null;
      return action();
    }
  };

  const openCreate = (mode: "submit" | "issue") => {
    setEditingId(null);
    setFormMode(mode);
    setDraft({
      ...EMPTY_DRAFT,
      scopeText: meta?.defaultScopeText || DEFAULT_BA_SCOPE_TEXT,
      startDate: dateToday(),
      endDate: dateInOneMonth(),
    });
    setPreviewUrl(null);
    setPreviewImageState("loading");
    setPreviewStale(false);
    setSealUploading(false);
    setSealFieldSessionKey((key) => key + 1);
    previewRequestRef.current += 1;
    previewInFlightRef.current = false;
    setPreviewLoading(false);
    setFormOpen(true);
  };

  const openEditForm = (certificate: BaCertificateListItem) => {
    setEditingId(certificate.id);
    setFormMode("submit");
    setDraft({
      companyName: certificate.companyName,
      shopName: certificate.shopName,
      phone: "",
      scopeText: certificate.scopeText,
      startDate: certificate.startDate,
      endDate: certificate.endDate,
    });
    setPreviewUrl(null);
    setPreviewImageState("loading");
    setPreviewStale(false);
    setSealUploading(false);
    setSealFieldSessionKey((key) => key + 1);
    previewRequestRef.current += 1;
    previewInFlightRef.current = false;
    setPreviewLoading(false);
    submitKeyRef.current = null;
    setDetailOpen(false);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setPreviewUrl(null);
    setPreviewImageState("loading");
    setPreviewStale(false);
    setSealUploading(false);
    setSealFieldSessionKey((key) => key + 1);
    previewRequestRef.current += 1;
    previewInFlightRef.current = false;
    setPreviewLoading(false);
    submitKeyRef.current = null;
  };

  const updateDraft = (key: keyof BaCertificateDraft, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (previewUrl || previewInFlightRef.current) {
      previewRequestRef.current += 1;
      previewInFlightRef.current = false;
      setPreviewLoading(false);
      setPreviewUrl(null);
      setPreviewStale(true);
    }
  };

  const preview = async () => {
    if (sealUploading) return;
    const hadPreview = Boolean(previewUrl);
    const requestId = ++previewRequestRef.current;
    previewInFlightRef.current = true;
    setPreviewLoading(true);
    setPreviewImageState("loading");
    try {
      const csrf = document.cookie.match(/(?:^|;\s*)__Host-csrf_token=([^;]+)/)?.[1];
      const response = await fetch(
        "/api/admin/subsites/ba/certificates/preview?w=900&format=webp",
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}),
          },
          body: JSON.stringify({ draft }),
        }
      );
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error?.message || "预览失败");
      }
      const blob = await response.blob();
      if (requestId !== previewRequestRef.current) return;
      setPreviewUrl(URL.createObjectURL(blob));
      setPreviewImageState("loading");
      setPreviewStale(false);
    } catch (err) {
      if (requestId === previewRequestRef.current) {
        setPreviewImageState(hadPreview ? "loaded" : "error");
        toast.error(err instanceof Error ? err.message : "预览失败");
      }
    } finally {
      if (requestId === previewRequestRef.current) {
        previewInFlightRef.current = false;
        setPreviewLoading(false);
      }
    }
  };

  const downloadCertificate = async (id: string, format: "png" | "pdf", certNumber: string) => {
    const key = `${id}:${format}`;
    if (downloadingKey) return;
    setDownloadingKey(key);
    try {
      await downloadFromUrl(
        `/api/admin/subsites/ba/certificates/${encodeURIComponent(id)}/download?format=${format}`,
        `${certNumber}.${format}`
      );
    } catch (err) {
      toast.error(getApiErrorMessage(err, "下载失败"));
    } finally {
      setDownloadingKey(null);
    }
  };

  const submitDraft = async () => {
    if (sealUploading) return;
    if (
      channels.length > 0 &&
      parseBaScopeChannelSelection(draft.scopeText, channels).selected.length === 0
    ) {
      toast.error("请至少选择一个授权平台");
      return;
    }
    setActionLoading(true);
    try {
      const signature = JSON.stringify({ editingId, formMode, draft });
      if (!submitKeyRef.current || submitKeyRef.current.signature !== signature) {
        submitKeyRef.current = { signature, key: crypto.randomUUID() };
      }
      const idempotencyKey = submitKeyRef.current.key;
      const result = await withStepUp(() =>
        editingId
          ? apiRequest<BaCertificateListItem>(
              `/api/admin/subsites/ba/certificates/${encodeURIComponent(editingId)}`,
              {
                method: "PATCH",
                body: { draft, idempotencyKey },
              }
            )
          : apiPost<BaCertificateListItem>("/api/admin/subsites/ba/certificates", {
              mode: formMode,
              draft,
              idempotencyKey,
            })
      );
      if (!result) return;
      submitKeyRef.current = null;
      toast.success(editingId ? "证书已更新" : formMode === "issue" ? "证书已核发" : "证书已提报");
      closeForm();
      await load();
    } catch (err) {
      toast.error(getApiErrorMessage(err, "提交失败"));
    } finally {
      setActionLoading(false);
    }
  };

  const openDetail = async (id: string) => {
    if (detailLoadingRef.current === id) return;
    detailLoadingRef.current = id;
    phoneReveal.hide();
    openCertificateUrl(id);
    setDetail(null);
    setDetailImageState("loading");
    setDetailImageRetryKey(0);
    setDetailLoading(true);
    setDetailOpen(true);
    try {
      const data = await apiGet<BaCertificateDetail>(
        `/api/admin/subsites/ba/certificates/${encodeURIComponent(id)}`
      );
      if (new URLSearchParams(window.location.search).get("certificate") !== id) return;
      setDetail(data);
    } catch (err) {
      if (new URLSearchParams(window.location.search).get("certificate") === id) {
        setDetailOpen(false);
        toast.error(getApiErrorMessage(err, "加载证书详情失败"));
      }
    } finally {
      if (detailLoadingRef.current === id) {
        detailLoadingRef.current = null;
        setDetailLoading(false);
      }
    }
  };

  const toggleCertificatePhone = async () => {
    if (!detail) return;
    if (phoneReveal.revealed) {
      phoneReveal.hide();
      return;
    }
    if (revealingPhone) return;
    setRevealingPhone(true);
    try {
      const data = await withStepUp(() =>
        apiGet<BaCertificateDetail>(
          `/api/admin/subsites/ba/certificates/${encodeURIComponent(detail.certificate.id)}?reveal=1`
        )
      );
      if (!data) return;
      setDetail(data);
      phoneReveal.reveal();
    } catch (err) {
      toast.error(getApiErrorMessage(err, "获取完整手机号失败"));
    } finally {
      setRevealingPhone(false);
    }
  };

  useEffect(() => {
    if (!certificateParam) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDetailOpen(false);
      return;
    }
    if (detail?.certificate.id === certificateParam && detailOpen) return;
    void openDetail(certificateParam);
    // 仅在 URL 参数变化时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [certificateParam]);

  const requestAction = (action: "reject" | "revoke" | "delete") => {
    setActionDialog({ action, reason: "" });
  };

  const runAction = async () => {
    if (!detail || !actionDialog) return;
    const reason = actionDialog.reason.trim();
    if (!reason) {
      toast.error(`请输入${ACTION_META[actionDialog.action].label}`);
      return;
    }
    const action = actionDialog.action;
    setActionLoading(true);
    try {
      const result = await withStepUp(() =>
        apiPost(
          `/api/admin/subsites/ba/certificates/${encodeURIComponent(detail.certificate.id)}/${action}`,
          {
            reason,
            idempotencyKey: crypto.randomUUID(),
          }
        )
      );
      if (result === null) return;
      toast.success("操作成功");
      setActionDialog(null);
      phoneReveal.hide();
      setDetailOpen(false);
      await load();
    } catch (err) {
      toast.error(getApiErrorMessage(err, "操作失败"));
    } finally {
      setActionLoading(false);
    }
  };

  const openIssueDialog = (certificate: BaCertificateListItem) => {
    phoneReveal.hide();
    setIssueSessionKey((key) => key + 1);
    setIssueCertificate(certificate);
    setIssueOpen(true);
    setDetailOpen(false);
  };

  const handleIssueConfirm = async ({
    draft: issueDraft,
    idempotencyKey,
  }: {
    draft: BaCertificateDraft;
    idempotencyKey: string;
  }): Promise<BaCertificateIssueResult> => {
    if (!issueCertificate) return "cancelled";
    const result = await withStepUp(() =>
      apiPost<BaCertificateListItem>(
        `/api/admin/subsites/ba/certificates/${encodeURIComponent(issueCertificate.id)}/issue`,
        { draft: issueDraft, idempotencyKey }
      )
    );
    if (result === null) return "cancelled";
    toast.success("证书已核发");
    setIssueOpen(false);
    setIssueCertificate(null);
    await load();
    return "issued";
  };

  const certificateColumns: Column<BaCertificateListItem>[] = [
    {
      key: "certNumber",
      title: "证书编号",
      width: "160px",
      render: (_, item) => (
        <span className="font-mono text-xs text-ink-muted">{item.certNumber}</span>
      ),
    },
    {
      key: "companyName",
      title: "公司 / 店铺",
      width: "220px",
      render: (_, item) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink">{item.companyName}</p>
          <p className="truncate text-xs text-ink-muted">{item.shopName}</p>
        </div>
      ),
    },
    {
      key: "scopeText",
      title: "授权范围",
      width: "180px",
      render: (_, item) => {
        const platforms = extractBaScopePlatforms(item.scopeText, channels);
        return (
          <span className="block truncate text-xs text-ink-secondary" title={item.scopeText}>
            {platforms.length > 0 ? platforms.join("、") : "—"}
          </span>
        );
      },
    },
    {
      key: "displayStatus",
      title: "状态",
      width: "100px",
      render: (_, item) => (
        <StatusBadge
          domain="baCertificate"
          status={item.displayStatus}
          label={getStatusLabel("baCertificate", item.displayStatus)}
        />
      ),
    },
    {
      key: "validity",
      title: "有效期",
      width: "160px",
      render: (_, item) => (
        <span className="text-xs text-ink-secondary">
          {item.startDate} ~ {item.endDate}
        </span>
      ),
    },
    {
      key: "auditorName",
      title: "操作人",
      width: "110px",
      render: (_, item) => (
        <span className="text-xs text-ink-secondary">{item.auditorName ?? "-"}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "150px",
      align: "right",
      render: (_, item) => (
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => void openDetail(item.id)}>
            详情
          </Button>
          {item.allowedActions.downloadPng &&
            item.artifact.pngReady &&
            can("ba:certificates:download") && (
              <Button
                variant="ghost"
                size="sm"
                loading={downloadingKey === `${item.id}:png`}
                onClick={() => void downloadCertificate(item.id, "png", item.certNumber)}
                leftIcon={<Download className="h-3.5 w-3.5" />}
              >
                PNG
              </Button>
            )}
        </div>
      ),
    },
  ];

  const renderCertificateMobileCard = (item: BaCertificateListItem) => {
    const platforms = extractBaScopePlatforms(item.scopeText, channels);
    return (
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-mono text-xs text-ink-muted">{item.certNumber}</p>
            <p className="mt-1 truncate font-medium text-ink">{item.companyName}</p>
            <p className="truncate text-xs text-ink-muted">{item.shopName}</p>
          </div>
          <StatusBadge
            domain="baCertificate"
            status={item.displayStatus}
            label={getStatusLabel("baCertificate", item.displayStatus)}
          />
        </div>
        <p className="mt-2 truncate text-xs text-ink-secondary" title={item.scopeText}>
          {platforms.length > 0 ? platforms.join("、") : "—"}
        </p>
        <p className="mt-2 text-xs text-ink-muted">
          {item.startDate} ~ {item.endDate}
        </p>
        <div className="mt-2 flex justify-end gap-1 border-t border-line pt-2">
          <Button variant="ghost" size="sm" onClick={() => void openDetail(item.id)}>
            详情
          </Button>
          {item.allowedActions.downloadPng &&
            item.artifact.pngReady &&
            can("ba:certificates:download") && (
              <Button
                variant="ghost"
                size="sm"
                loading={downloadingKey === `${item.id}:png`}
                onClick={() => void downloadCertificate(item.id, "png", item.certNumber)}
                leftIcon={<Download className="h-3.5 w-3.5" />}
              >
                PNG
              </Button>
            )}
        </div>
      </div>
    );
  };

  const today = useMemo(() => dateToday(), []);

  const hasDetailPreview = Boolean(
    detail &&
    (detail.certificate.displayStatus === "PENDING" ||
      detail.certificate.displayStatus === "REJECTED" ||
      (detail.certificate.artifact.pngReady && can("ba:certificates:download")))
  );
  const detailPreviewUrl = (width: number) =>
    detail
      ? `/api/admin/subsites/ba/certificates/${encodeURIComponent(
          detail.certificate.id
        )}/preview?w=${width}&format=webp`
      : "";

  return (
    <PageStack>
      <PageHeader
        title="BA 证书管理"
        description="品牌授权证书查看、核发、吊销与下载；业务状态由 BA 子站执行。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load()}
              disabled={loading}
              loading={loading}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              刷新
            </Button>
            {canSubmit && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openCreate("submit")}
                leftIcon={<Plus className="h-4 w-4" />}
              >
                提报证书
              </Button>
            )}
            {canIssue && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openCreate("issue")}
                leftIcon={<FileCheck2 className="h-4 w-4" />}
              >
                直接核发
              </Button>
            )}
          </div>
        }
      />

      <AdminHubTabs section="ba" />

      <PanelCard padding="sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-col gap-2 sm:flex-row">
            <AdminSearchInput
              value={search}
              onCommit={(next) => update({ search: next || null }, { replace: true })}
              ariaLabel="搜索证书"
              placeholder="搜索证书编号、公司或店铺"
              className="flex-1"
            />
            <div className="w-full sm:w-40">
              <Select
                aria-label="按证书状态筛选"
                value={status}
                onChange={(event) =>
                  update({ status: event.target.value === "ALL" ? null : event.target.value })
                }
                options={[
                  { value: "ALL", label: "全部状态" },
                  { value: "PENDING", label: "待审核" },
                  { value: "UPCOMING", label: "待生效" },
                  { value: "ISSUED", label: "已签发" },
                  { value: "EXPIRED", label: getStatusLabel("baCertificate", "EXPIRED") },
                  { value: "REVOKED", label: getStatusLabel("baCertificate", "REVOKED") },
                  { value: "REJECTED", label: getStatusLabel("baCertificate", "REJECTED") },
                ]}
              />
            </div>
          </div>
          <span className="text-xs text-ink-muted">共 {total} 条</span>
        </div>
      </PanelCard>

      <DataTable
        columns={certificateColumns}
        data={items}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        rowKey="id"
        minWidth="900px"
        emptyText="暂无证书"
        ariaLabel="BA 证书列表"
        onRowClick={(item) => void openDetail(item.id)}
        pagination={{
          page,
          pageSize,
          total,
          onChange: (nextPage) => update({ page: String(nextPage) }, { resetPage: false }),
        }}
        mobileCard={renderCertificateMobileCard}
      />

      <Modal
        open={formOpen}
        onClose={closeForm}
        closeGuard={() => !actionLoading}
        title={editingId ? "编辑待审证书" : formMode === "issue" ? "直接核发证书" : "提报待审证书"}
        size="xl"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={closeForm} disabled={actionLoading}>
              取消
            </Button>
            <Button
              variant="outline"
              onClick={() => void preview()}
              loading={previewLoading}
              disabled={sealUploading || actionLoading}
            >
              生成预览
            </Button>
            <Button
              onClick={() => void submitDraft()}
              loading={actionLoading}
              disabled={sealUploading}
            >
              {formMode === "issue" ? "确认核发" : "提交审核"}
            </Button>
          </div>
        }
      >
        {formMode === "issue" && canIssue && (
          <BaCertificateSealField
            key={sealFieldSessionKey}
            runWithStepUp={withStepUp}
            value={draft.sealImage ?? ""}
            onChange={(url) => updateDraft("sealImage", url)}
            onUploadingChange={setSealUploading}
            disabled={actionLoading}
            className="mb-4"
          />
        )}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <Input
              label="公司名称"
              value={draft.companyName}
              onChange={(event) => updateDraft("companyName", event.target.value)}
            />
            <Input
              label="店铺 / 平台名称"
              value={draft.shopName}
              onChange={(event) => updateDraft("shopName", event.target.value)}
            />
            <Input
              label="手机号"
              value={draft.phone ?? ""}
              placeholder={editingId ? "留空则保留原手机号" : undefined}
              onChange={(event) => updateDraft("phone", event.target.value)}
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="开始日期"
                type="date"
                value={draft.startDate ?? ""}
                onChange={(event) => updateDraft("startDate", event.target.value)}
              />
              <Input
                label="结束日期"
                type="date"
                min={today}
                value={draft.endDate ?? ""}
                onChange={(event) => updateDraft("endDate", event.target.value)}
              />
            </div>
          </div>
          <div className="space-y-3">
            <BaCertificateChannelPicker
              channels={channels}
              scopeText={draft.scopeText}
              onChange={(value) => updateDraft("scopeText", value)}
              disabled={actionLoading}
            />
            <div>
              <label htmlFor="ba-certificate-scope-text" className="text-sm font-medium text-ink">
                授权范围说明
              </label>
              <textarea
                id="ba-certificate-scope-text"
                value={draft.scopeText}
                onChange={(event) => updateDraft("scopeText", event.target.value)}
                rows={10}
                className="mt-1.5 w-full rounded-control border border-line-strong p-3 text-sm outline-none focus:border-brand-primary"
              />
            </div>
          </div>
        </div>
        {formMode === "submit" && (
          <p className="mt-3 text-xs text-ink-muted">
            核发时由管理员确认签章（默认使用系统公章）；建议先“生成预览”核对证书信息。
          </p>
        )}
        {previewStale && !previewUrl && (
          <p className="mt-3 text-xs text-status-warning-fg" role="status">
            内容已更新，请重新生成预览。
          </p>
        )}
        {previewUrl && (
          <div className="mt-4 overflow-hidden rounded-control border border-line bg-surface p-2">
            <div
              className="relative flex min-h-[240px] items-center justify-center"
              aria-busy={previewImageState === "loading"}
            >
              {previewImageState === "loading" && (
                <Skeleton className="aspect-[800/1131] max-h-[560px] w-full max-w-[396px]" />
              )}
              {previewImageState === "error" ? (
                <div className="flex flex-col items-center gap-3 py-10 text-center">
                  <p className="text-sm text-ink-muted">证书预览加载失败</p>
                  <Button variant="outline" size="sm" onClick={() => void preview()}>
                    重新生成预览
                  </Button>
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt="证书预览"
                  width={800}
                  height={1131}
                  decoding="async"
                  onLoad={() => setPreviewImageState("loaded")}
                  onError={() => setPreviewImageState("error")}
                  onClick={() => window.open(previewUrl, "_blank", "noopener,noreferrer")}
                  className={
                    previewImageState === "loading"
                      ? "pointer-events-none absolute h-0 w-0 opacity-0"
                      : "mx-auto max-h-[560px] w-auto cursor-zoom-in"
                  }
                />
              )}
            </div>
            <p className="mt-2 px-2 text-center text-xs text-ink-muted">
              {formMode === "submit"
                ? "预览带“审核中 · 未核发”水印，最终证书以管理员核发为准；签章由公司统一加盖。"
                : draft.sealImage
                  ? "当前预览签章：自定义签章"
                  : "当前预览签章：系统默认公章"}
            </p>
          </div>
        )}
      </Modal>

      <Modal
        open={detailOpen}
        onClose={() => {
          phoneReveal.hide();
          setDetailOpen(false);
          setDetailImageState("loading");
        }}
        onExitComplete={() => {
          if (!detailOpen && certificateParam) closeCertificateUrl();
        }}
        title={detail?.certificate.certNumber ?? "证书详情"}
        size="full"
        variant="drawer"
        drawerStyle="floating"
        footer={
          detail && (
            <div className="flex flex-wrap justify-end gap-2">
              {detail.certificate.allowedActions.update && (
                <Button variant="outline" onClick={() => openEditForm(detail.certificate)}>
                  编辑待审
                </Button>
              )}
              {detail.certificate.allowedActions.issue && (
                <Button
                  onClick={() => openIssueDialog(detail.certificate)}
                  disabled={actionLoading}
                >
                  核发
                </Button>
              )}
              {detail.certificate.allowedActions.reject && (
                <Button variant="outline" onClick={() => requestAction("reject")}>
                  拒绝
                </Button>
              )}
              {detail.certificate.allowedActions.revoke && (
                <Button variant="danger" onClick={() => requestAction("revoke")}>
                  吊销
                </Button>
              )}
              {detail.certificate.allowedActions.delete && (
                <Button variant="danger" onClick={() => requestAction("delete")}>
                  删除
                </Button>
              )}
            </div>
          )
        }
      >
        {detailLoading && (
          <div
            className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(360px,42%)]"
            aria-busy="true"
            aria-label="正在加载证书详情"
          >
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                {Array.from({ length: 6 }).map((_, index) => (
                  <div key={index} className="space-y-2">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-4 w-32" />
                  </div>
                ))}
              </div>
              <Skeleton className="h-20 w-full rounded-control" />
              <div className="space-y-2">
                {Array.from({ length: 3 }).map((_, index) => (
                  <Skeleton key={index} className="h-16 w-full rounded-control" />
                ))}
              </div>
            </div>
            <div className="order-first space-y-3 lg:order-none">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="aspect-[800/1131] w-full rounded-control" />
              <Skeleton className="h-8 w-full" />
            </div>
          </div>
        )}
        {detail && (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(360px,42%)]">
            <div className="min-w-0 space-y-4 text-sm">
              <DescriptionList columns={2} density="compact">
                <DescriptionItem label="状态">
                  <StatusBadge
                    domain="baCertificate"
                    status={detail.certificate.displayStatus}
                    label={getStatusLabel("baCertificate", detail.certificate.displayStatus)}
                  />
                </DescriptionItem>
                <DescriptionItem label="有效期">
                  {detail.certificate.startDate} ~ {detail.certificate.endDate}
                </DescriptionItem>
                <DescriptionItem label="公司">{detail.certificate.companyName}</DescriptionItem>
                <DescriptionItem label="店铺">{detail.certificate.shopName}</DescriptionItem>
                <DescriptionItem label="手机号">
                  <span className="flex flex-wrap items-center gap-2">
                    <span>
                      {phoneReveal.revealed && detail.certificate.phone
                        ? detail.certificate.phone
                        : (detail.certificate.phoneMasked ?? "-")}
                    </span>
                    {(detail.certificate.phone || detail.certificate.phoneMasked) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={revealingPhone}
                        onClick={() => void toggleCertificatePhone()}
                      >
                        {phoneReveal.revealed
                          ? `隐藏（${phoneReveal.remainingSeconds}s）`
                          : revealingPhone
                            ? "验证中..."
                            : "查看完整手机号"}
                      </Button>
                    )}
                  </span>
                </DescriptionItem>
                <DescriptionItem label="提报人">
                  {detail.certificate.auditorName ?? "-"}
                </DescriptionItem>
              </DescriptionList>
              <div>
                <div className="text-xs text-ink-muted">授权范围</div>
                <p className="whitespace-pre-wrap leading-relaxed">
                  {detail.certificate.scopeText}
                </p>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">操作时间线</h3>
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {detail.timeline.length === 0 ? (
                    <p className="text-xs text-ink-muted">暂无记录</p>
                  ) : (
                    detail.timeline.map((item) => (
                      <div key={item.id} className="rounded-control border border-line p-3 text-xs">
                        <div className="font-medium">{item.action}</div>
                        {item.comment && (
                          <div className="mt-1 text-ink-secondary">{item.comment}</div>
                        )}
                        {item.reason && (
                          <div className="mt-1 text-ink-muted">原因：{item.reason}</div>
                        )}
                        <div className="mt-1 text-ink-faint">
                          {item.actorName ?? "-"} · {formatDateTime(item.createdAt)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
            <div className="order-first space-y-3 lg:sticky lg:top-0 lg:order-none lg:self-start">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium text-ink">证书预览</h3>
                    <StatusBadge
                      domain="baCertificate"
                      status={detail.certificate.displayStatus}
                      label={getStatusLabel("baCertificate", detail.certificate.displayStatus)}
                    />
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    {detail.certificate.displayStatus === "PENDING" ||
                    detail.certificate.displayStatus === "REJECTED"
                      ? "实时预览（未核发，带审核水印）"
                      : "已签发证书文件"}
                  </p>
                </div>
                {hasDetailPreview && (
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<Maximize2 className="h-4 w-4" />}
                    onClick={() => {
                      window.open(detailPreviewUrl(1600), "_blank", "noopener,noreferrer");
                    }}
                  >
                    查看大图
                  </Button>
                )}
              </div>

              {hasDetailPreview ? (
                <div
                  className="relative overflow-hidden rounded-control border border-line bg-surface-subtle"
                  aria-busy={detailImageState === "loading"}
                >
                  {detailImageState === "loading" && (
                    <Skeleton className="aspect-[800/1131] w-full rounded-none" />
                  )}
                  {detailImageState === "error" ? (
                    <div className="flex aspect-[800/1131] flex-col items-center justify-center gap-3 p-6 text-center">
                      <p className="text-sm text-ink-muted">证书预览加载失败</p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setDetailImageState("loading");
                          setDetailImageRetryKey((key) => key + 1);
                        }}
                      >
                        重新加载
                      </Button>
                    </div>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={detailImageRetryKey}
                      src={`${detailPreviewUrl(720)}&v=${detailImageRetryKey}`}
                      srcSet={`${detailPreviewUrl(360)}&v=${detailImageRetryKey} 360w, ${detailPreviewUrl(
                        720
                      )}&v=${detailImageRetryKey} 720w`}
                      sizes="(min-width: 1024px) 480px, 100vw"
                      alt={`证书 ${detail.certificate.certNumber} 预览`}
                      width={800}
                      height={1131}
                      decoding="async"
                      onLoad={() => setDetailImageState("loaded")}
                      onError={() => setDetailImageState("error")}
                      onClick={() => {
                        window.open(detailPreviewUrl(1600), "_blank", "noopener,noreferrer");
                      }}
                      className={
                        detailImageState === "loading"
                          ? "pointer-events-none absolute inset-0 h-full w-full opacity-0"
                          : "h-auto max-h-[calc(100dvh-12rem)] w-full cursor-zoom-in object-contain opacity-100 transition-opacity"
                      }
                    />
                  )}
                </div>
              ) : (
                <div className="rounded-control border border-line bg-surface-subtle p-4 text-xs text-ink-muted">
                  证书文件尚未生成，或当前账号没有下载权限。
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {detail.certificate.allowedActions.downloadPng &&
                  detail.certificate.artifact.pngReady &&
                  can("ba:certificates:download") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      loading={downloadingKey === `${detail.certificate.id}:png`}
                      onClick={() =>
                        void downloadCertificate(
                          detail.certificate.id,
                          "png",
                          detail.certificate.certNumber
                        )
                      }
                      leftIcon={<Download className="h-4 w-4" />}
                    >
                      PNG
                    </Button>
                  )}
                {detail.certificate.allowedActions.downloadPdf &&
                  detail.certificate.artifact.pdfReady &&
                  can("ba:certificates:download") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="flex-1"
                      loading={downloadingKey === `${detail.certificate.id}:pdf`}
                      onClick={() =>
                        void downloadCertificate(
                          detail.certificate.id,
                          "pdf",
                          detail.certificate.certNumber
                        )
                      }
                      leftIcon={<Download className="h-4 w-4" />}
                    >
                      PDF
                    </Button>
                  )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(actionDialog)}
        onClose={() => {
          if (!actionLoading) setActionDialog(null);
        }}
        title={actionDialog ? ACTION_META[actionDialog.action].title : ""}
        size="sm"
        closeOnBackdrop={!actionLoading}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setActionDialog(null)}
              disabled={actionLoading}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={actionLoading}
              disabled={!actionDialog?.reason.trim()}
              onClick={() => void runAction()}
            >
              {actionDialog ? ACTION_META[actionDialog.action].confirmText : "确认"}
            </Button>
          </div>
        }
      >
        {actionDialog && (
          <Textarea
            label={ACTION_META[actionDialog.action].label}
            placeholder={ACTION_META[actionDialog.action].placeholder}
            value={actionDialog.reason}
            onChange={(event) =>
              setActionDialog((current) =>
                current ? { ...current, reason: event.target.value } : current
              )
            }
            rows={3}
            maxLength={500}
            required
            data-autofocus
          />
        )}
      </Modal>

      <BaCertificateIssueDialog
        key={issueSessionKey}
        open={issueOpen}
        certificate={issueCertificate}
        channels={channels}
        runWithStepUp={withStepUp}
        onClose={() => {
          setIssueOpen(false);
          setIssueCertificate(null);
        }}
        onConfirm={handleIssueConfirm}
      />

      {totpModal}
    </PageStack>
  );
}

export default function BaCertificatesPage() {
  return (
    <RequirePermission permission="ba:certificates:read">
      <CertificatesContent />
    </RequirePermission>
  );
}
