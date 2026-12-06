"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Download,
  Eye,
  Trash2,
  Clock,
  FileText,
  User,
  Briefcase,
  FolderPlus,
  Folder,
  Edit2,
  X,
  Tag,
  RefreshCw,
} from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Badge } from "@/components/ui/Badge";
import { Textarea } from "@/components/ui/Textarea";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { cn } from "@/lib/utils";
import { apiGet, apiPost, apiPatch, apiDelete, ApiError } from "@/lib/api-client";
import { downloadFromUrl } from "@/lib/client-download";
import { formatDateTime as formatDate } from "@/lib/format";
import { apiConsole } from "@/lib/logger";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useListQuery } from "@/hooks/useListQuery";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { useSensitiveReveal } from "@/hooks/useSensitiveReveal";
import { useUrlDetail } from "@/hooks/useUrlDetail";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  AdminSearchInput,
  CollapsiblePanel,
  DataTable,
  DateRangeFilter,
  ErrorState,
  FilterChips,
  IconButton,
  InlineSelect,
  PageHeader,
  PageStack,
  PanelCard,
  RequirePermission,
  SegmentedControl,
  StatusBadge,
  type Column,
} from "@/components/admin";
import { RecordAccountLinkControl } from "@/components/admin/RecordAccountLinkControl";
import { getStatusLabel } from "@/lib/admin-status";
import { ApplicationBoard } from "./ApplicationBoard";

interface Job {
  id: string;
  title: string;
  titleEn: string;
  location?: string;
  type?: string;
}

interface ApplicationFolder {
  id: string;
  name: string;
  description?: string | null;
  applicationCount: number;
}

interface Application {
  id: string;
  userId: string | null;
  jobId: string;
  name: string;
  phone: string;
  hasResume: boolean;
  resumeFileName?: string | null;
  resumeSize?: number | null;
  jobTitleSnapshot?: string | null;
  status: string;
  notes?: string | null;
  folderId: string | null;
  rating?: number | null;
  tags?: string[];
  source?: string | null;
  rejectionReason?: string | null;
  lastContactedAt?: string | null;
  interviews?: {
    id: string;
    scheduledAt: string;
    durationMinutes: number;
    mode: string;
    locationOrLink: string | null;
    interviewer: string | null;
    note: string | null;
    result: string;
  }[];
  events?: {
    id: string;
    type: string;
    fromStatus: string | null;
    toStatus: string | null;
    note: string | null;
    createdAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
  canViewSensitive?: boolean;
  job: Job;
  folder?: { id: string; name: string } | null;
}

const APPLICATION_STATUSES = [
  "pending",
  "reviewed",
  "interview_scheduled",
  "interviewed",
  "offer",
  "rejected",
  "hired",
  "withdrawn",
] as const;

const INTERVIEW_MODE_LABELS: Record<string, string> = {
  VIDEO: "视频",
  ONSITE: "现场",
  PHONE: "电话",
};

const INTERVIEW_RESULT_LABELS: Record<string, string> = {
  PENDING: "待面试",
  PASSED: "通过",
  FAILED: "未通过",
  CANCELLED: "已取消",
};

const APPLICATION_EVENT_LABELS: Record<string, string> = {
  STATUS_CHANGED: "状态变更",
  NOTE_ADDED: "更新备注",
  RATING_CHANGED: "修改评级",
  TAGS_CHANGED: "修改标签",
  SOURCE_CHANGED: "修改来源",
  INTERVIEW_CREATED: "安排面试",
  INTERVIEW_UPDATED: "更新面试",
  INTERVIEW_RESULT: "更新面试结果",
  INTERVIEW_DELETED: "删除面试",
};

const JOB_TYPE_LABELS: Record<string, string> = {
  fulltime: "全职",
  parttime: "兼职",
  intern: "实习",
};

function formatFileSize(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AdminApplicationsContent() {
  const router = useRouter();
  const { get, getNumber, update } = useListQuery();
  const { success, error: showError } = useToast();
  const { can: canAdmin } = useAdminPermissions();
  const { requireTotp, totpModal } = useTotpConfirm();
  const canWrite = canAdmin("applications:write");
  const canDelete = canAdmin("applications:delete");
  const canExport = canAdmin("applications:export");
  const canReadJobs = canAdmin("jobs:read");
  const takeLatest = useLatestRequest();
  const takeLatestDetail = useLatestRequest();

  // 列表状态全部由 URL 派生，刷新/分享/前进后退可恢复
  const page = getNumber("page", 1);
  const searchParam = get("search");
  const statusFilter = get("status", "all");
  const jobFilter = get("jobId", "all");
  const folderFilter = get("folderId", "all");
  const dateFrom = get("dateFrom");
  const dateTo = get("dateTo");
  const viewMode = get("view", "list");
  const [exporting, setExporting] = useState(false);
  const [inlineStatusId, setInlineStatusId] = useState<string | null>(null);

  // 状态
  const [applications, setApplications] = useState<Application[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [total, setTotal] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]);

  // 分类夹相关状态
  const [folders, setFolders] = useState<ApplicationFolder[]>([]);
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [editingFolder, setEditingFolder] = useState<ApplicationFolder | null>(null);
  const [folderForm, setFolderForm] = useState({ name: "", description: "" });
  const [savingFolder, setSavingFolder] = useState(false);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<ApplicationFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  // 详情弹窗
  const [detailApplication, setDetailApplication] = useState<Application | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [revealingPhone, setRevealingPhone] = useState(false);
  const [evaluation, setEvaluation] = useState({ rating: "", tags: "", source: "" });
  const [savingEvaluation, setSavingEvaluation] = useState(false);
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [interviewSaving, setInterviewSaving] = useState(false);
  const [interviewTimeError, setInterviewTimeError] = useState("");
  const [folderNameError, setFolderNameError] = useState("");
  const [interviewForm, setInterviewForm] = useState({
    scheduledAt: "",
    durationMinutes: "30",
    mode: "VIDEO",
    locationOrLink: "",
    interviewer: "",
    note: "",
  });
  const maskedPhoneRef = useRef<string | null>(null);
  const {
    revealed: phoneRevealed,
    remainingSeconds: phoneRevealRemaining,
    reveal: markPhoneRevealed,
    hide: hidePhone,
  } = useSensitiveReveal({
    onHide: () => {
      setDetailApplication((prev) =>
        prev && maskedPhoneRef.current ? { ...prev, phone: maskedPhoneRef.current } : prev
      );
    },
  });
  const [editingNotes, setEditingNotes] = useState("");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const detailIdRef = useRef<string | null>(null);
  const {
    value: applicationParam,
    open: openApplicationUrl,
    close: closeApplicationUrl,
  } = useUrlDetail("application");

  // 删除确认
  const [deleteTarget, setDeleteTarget] = useState<Application | null>(null);
  const [deleting, setDeleting] = useState(false);

  // 获取分类夹列表
  const fetchFolders = useCallback(async () => {
    try {
      const data = await apiGet<ApplicationFolder[]>("/api/admin/application-folders");
      setFolders(data);
    } catch (error) {
      apiConsole.error("获取分类夹列表失败:", error);
    }
  }, []);

  // 获取职位列表（用于筛选；超过 100 个时继续翻页）
  const fetchJobs = useCallback(async () => {
    if (!canReadJobs) return;
    try {
      const firstPage = await apiGet<{
        items: Job[];
        pagination?: { total?: number; totalPages?: number };
      }>("/api/admin/jobs", { page: 1, pageSize: 100 });
      let items = firstPage.items;
      const totalPages = Math.min(
        firstPage.pagination?.totalPages ??
          Math.ceil((firstPage.pagination?.total ?? items.length) / 100),
        10
      );
      for (let nextPage = 2; nextPage <= totalPages; nextPage += 1) {
        const data = await apiGet<{ items: Job[] }>("/api/admin/jobs", {
          page: nextPage,
          pageSize: 100,
        });
        items = items.concat(data.items);
      }
      setJobs(items);
    } catch (error) {
      apiConsole.error("获取职位列表失败:", error);
      showError("职位筛选加载失败，请刷新页面重试");
    }
  }, [canReadJobs, showError]);

  useEffect(() => {
    deferInEffect(() => {
      fetchJobs();
      fetchFolders();
    });
  }, [fetchJobs, fetchFolders]);

  // 获取申请列表
  const fetchApplications = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setLoadError(false);
    try {
      const params = new URLSearchParams({
        page: page.toString(),
        pageSize: "20",
      });
      if (searchParam) params.set("search", searchParam);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (jobFilter !== "all") params.set("jobId", jobFilter);
      if (folderFilter !== "all") params.set("folderId", folderFilter);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);

      const data = await apiGet<{
        items: Application[];
        pagination: { total: number };
        pendingCount: number;
      }>("/api/admin/applications", Object.fromEntries(params.entries()));
      if (!isLatest()) return;

      setApplications(data.items);
      setTotal(data.pagination.total);
      setPendingCount(data.pendingCount);
    } catch (error) {
      if (!isLatest()) return;
      apiConsole.error("获取申请列表失败:", error);
      if (error instanceof ApiError && error.status === 401) {
        showError("登录已过期，请重新登录");
        router.push("/admin-login?reauth=1");
        return;
      }
      showError(error instanceof ApiError ? error.message : "网络异常，请刷新重试");
      setApplications([]);
      setTotal(0);
      setPendingCount(0);
      setLoadError(true);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [
    page,
    searchParam,
    statusFilter,
    jobFilter,
    folderFilter,
    dateFrom,
    dateTo,
    showError,
    router,
    takeLatest,
  ]);

  useEffect(() => {
    deferInEffect(fetchApplications);
  }, [fetchApplications]);

  useEffect(() => {
    const totalPages = Math.ceil(total / 20);
    if (totalPages > 0 && page > totalPages) {
      update({ page: String(totalPages) }, { replace: true, resetPage: false });
    }
  }, [page, total, update]);

  // 更新状态（详情弹窗用函数式更新，避免闭包里的旧状态覆盖）
  const exportCandidates = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (jobFilter !== "all") params.set("jobId", jobFilter);
      if (folderFilter !== "all") params.set("folderId", folderFilter);
      if (searchParam) params.set("search", searchParam);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);
      const run = () =>
        downloadFromUrl(`/api/admin/applications/export?${params.toString()}`, "candidates.csv");
      try {
        await run();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await run();
      }
      success("候选人清单已开始下载（手机号已脱敏）");
    } catch (error) {
      showError(error instanceof Error ? error.message : "导出失败，请稍后重试");
    } finally {
      setExporting(false);
    }
  };

  const updateStatus = async (application: Application, newStatus: string, toastMsg?: string) => {
    try {
      const updated = await apiPatch<Application>(`/api/admin/applications/${application.id}`, {
        status: newStatus,
        // 手动传入当前状态：若已被改过状态，后端拒绝，避免静默覆盖
        expectedStatus: application.status,
        expectedUpdatedAt: application.updatedAt,
      });
      success(toastMsg || "状态已更新");
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      setDetailApplication((prev) =>
        prev && prev.id === application.id
          ? { ...prev, status: newStatus, updatedAt: updated.updatedAt ?? prev.updatedAt }
          : prev
      );
      fetchApplications();
    } catch (err) {
      if (err instanceof ApiError && err.code === "STATUS_CONFLICT") {
        showError("该申请状态已被其他管理员更新，已刷新列表");
        fetchApplications();
        return;
      }
      showError(err instanceof Error ? err.message : "更新失败");
    }
  };

  const changeInlineStatus = async (application: Application, status: string) => {
    if (inlineStatusId) return;
    setInlineStatusId(application.id);
    try {
      await updateStatus(application, status);
    } finally {
      setInlineStatusId(null);
    }
  };

  // 保存备注
  const [savingNotes, setSavingNotes] = useState(false);
  const folderBaseline = editingFolder
    ? { name: editingFolder.name, description: editingFolder.description || "" }
    : { name: "", description: "" };
  const isFolderDirty =
    showFolderModal &&
    (folderForm.name !== folderBaseline.name ||
      folderForm.description !== folderBaseline.description);
  const isNotesDirty = !!detailApplication && editingNotes !== (detailApplication.notes ?? "");
  const { guardClose: guardCloseFolder } = useUnsavedChanges(isFolderDirty);
  const { guardClose: guardCloseNotes } = useUnsavedChanges(isNotesDirty);
  const revealPhone = async () => {
    if (!detailApplication || revealingPhone) return;
    setRevealingPhone(true);
    try {
      const request = () =>
        apiPost<{ phone: string }>(`/api/admin/applications/${detailApplication.id}/phone`, {});
      let data: { phone: string };
      try {
        data = await request();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        data = await request();
      }
      setDetailApplication((prev) => (prev ? { ...prev, phone: data.phone } : prev));
      markPhoneRevealed();
    } catch (err) {
      showError(err instanceof Error ? err.message : "查看完整手机号失败");
    } finally {
      setRevealingPhone(false);
    }
  };

  const saveNotes = async () => {
    if (!detailApplication) return;
    if (editingNotes.length > 5000) {
      showError("备注不能超过 5000 字");
      return;
    }

    setSavingNotes(true);
    try {
      const updated = await apiPatch<Application>(
        `/api/admin/applications/${detailApplication.id}`,
        {
          notes: editingNotes,
          // 乐观锁：防止覆盖其他管理员刚保存的备注/状态
          expectedUpdatedAt: detailApplication.updatedAt,
        }
      );
      success("备注已保存");
      setDetailApplication((prev) =>
        prev
          ? {
              ...prev,
              notes: updated.notes ?? editingNotes,
              updatedAt: updated.updatedAt ?? prev.updatedAt,
            }
          : prev
      );
      fetchApplications();
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "STALE_APPLICATION" || err.code === "STATUS_CONFLICT")
      ) {
        showError("该申请已被其他管理员修改，请刷新后重试");
        fetchApplications();
        return;
      }
      showError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingNotes(false);
    }
  };

  const saveEvaluation = async () => {
    if (!detailApplication) return;
    setSavingEvaluation(true);
    try {
      const updated = await apiPatch<Application>(
        `/api/admin/applications/${detailApplication.id}`,
        {
          rating: evaluation.rating ? Number(evaluation.rating) : null,
          tags: evaluation.tags
            .split(/[,，]/)
            .map((tag) => tag.trim())
            .filter(Boolean)
            .slice(0, 10),
          source: evaluation.source.trim() || null,
          expectedUpdatedAt: detailApplication.updatedAt,
        }
      );
      setDetailApplication((prev) =>
        prev
          ? {
              ...prev,
              rating: updated.rating ?? null,
              tags: updated.tags ?? [],
              source: updated.source ?? null,
              updatedAt: updated.updatedAt ?? prev.updatedAt,
            }
          : prev
      );
      success("候选人评价已保存");
      fetchApplications();
    } catch (error) {
      showError(error instanceof Error ? error.message : "保存评价失败");
    } finally {
      setSavingEvaluation(false);
    }
  };

  const reloadDetailForInterview = async () => {
    if (!detailApplication) return;
    const detail = await apiGet<Application>(`/api/admin/applications/${detailApplication.id}`);
    setDetailApplication(detail);
  };

  const createInterview = async () => {
    if (!detailApplication) return;
    if (!interviewForm.scheduledAt) {
      setInterviewTimeError("请选择面试时间");
      return;
    }
    setInterviewTimeError("");
    setInterviewSaving(true);
    try {
      await apiPost(`/api/admin/applications/${detailApplication.id}/interviews`, {
        scheduledAt: new Date(interviewForm.scheduledAt).toISOString(),
        durationMinutes: Number(interviewForm.durationMinutes) || 30,
        mode: interviewForm.mode,
        locationOrLink: interviewForm.locationOrLink.trim() || undefined,
        interviewer: interviewForm.interviewer.trim() || undefined,
        note: interviewForm.note.trim() || undefined,
      });
      success("面试已安排");
      setInterviewOpen(false);
      setInterviewForm({
        scheduledAt: "",
        durationMinutes: "30",
        mode: "VIDEO",
        locationOrLink: "",
        interviewer: "",
        note: "",
      });
      await reloadDetailForInterview();
      fetchApplications();
    } catch (error) {
      showError(error instanceof Error ? error.message : "安排面试失败");
    } finally {
      setInterviewSaving(false);
    }
  };

  const updateInterviewResult = async (interviewId: string, result: string) => {
    if (!detailApplication) return;
    try {
      await apiPatch(`/api/admin/applications/${detailApplication.id}/interviews/${interviewId}`, {
        result,
      });
      success("面试结果已更新");
      await reloadDetailForInterview();
    } catch (error) {
      showError(error instanceof Error ? error.message : "更新面试结果失败");
    }
  };

  // 删除申请
  const handleDelete = async () => {
    if (!deleteTarget) return;

    setDeleting(true);
    try {
      const runDelete = () => apiDelete(`/api/admin/applications/${deleteTarget.id}`);
      try {
        await runDelete();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await runDelete();
      }
      success("申请已删除");
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      setDeleteTarget(null);
      // 分类夹计数会因删除而变化
      fetchFolders();
      // 删除本页最后一条时回退一页
      if (applications.length === 1 && page > 1) {
        update({ page: String(page - 1) }, { resetPage: false });
      } else {
        fetchApplications();
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const applyDetailState = (detail: Application) => {
    setDetailApplication(detail);
    setEditingNotes(detail.notes ?? "");
    setEvaluation({
      rating: detail.rating ? String(detail.rating) : "",
      tags: (detail.tags ?? []).join(", "),
      source: detail.source ?? "",
    });
  };

  const reloadDetail = async (id: string) => {
    const isLatest = takeLatestDetail();
    try {
      const detail = await apiGet<Application>(`/api/admin/applications/${id}`);
      if (!isLatest() || detailIdRef.current !== id) return;
      applyDetailState(detail);
    } catch {
      // 静默失败：下一次打开详情会重新拉取
    }
  };

  const autoMarkReviewed = async (application: Application) => {
    try {
      const updated = await apiPatch<Application>(`/api/admin/applications/${application.id}`, {
        status: "reviewed",
        expectedStatus: application.status,
        expectedUpdatedAt: application.updatedAt,
      });
      window.dispatchEvent(new Event("admin:nav-counts-refresh"));
      setDetailApplication((prev) =>
        prev && prev.id === application.id
          ? { ...prev, status: "reviewed", updatedAt: updated.updatedAt ?? prev.updatedAt }
          : prev
      );
      fetchApplications();
    } catch (err) {
      if (err instanceof ApiError && err.code === "STATUS_CONFLICT") {
        // 其他管理员已改状态：不要覆盖，拉取最新详情
        showError("该申请状态已被其他管理员更新");
        fetchApplications();
        await reloadDetail(application.id);
      }
      // 自动标记失败不打断查看流程
    }
  };

  const closeDetail = () => {
    // 使仍在飞行中的详情请求失效，避免关闭后又被写回
    takeLatestDetail();
    detailIdRef.current = null;
    setDetailApplication(null);
    setDetailLoading(false);
  };

  // 查看详情：列表只返回脱敏字段，详情单独请求（同时触发 application_detail_view 审计）
  const viewDetail = async (application: Application) => {
    openApplicationUrl(application.id);
    detailIdRef.current = application.id;
    hidePhone();
    maskedPhoneRef.current = application.phone;
    setDetailApplication(application);
    setDetailLoading(true);
    setEditingNotes("");
    setEvaluation({ rating: "", tags: "", source: "" });
    const isLatest = takeLatestDetail();
    try {
      const detail = await apiGet<Application>(`/api/admin/applications/${application.id}`);
      if (!isLatest()) return;
      applyDetailState(detail);
      // 自动标记为已查看（需要 applications:write，异步更新详情状态）
      if (detail.status === "pending" && canWrite) {
        void autoMarkReviewed(detail);
      }
    } catch (err) {
      if (!isLatest()) return;
      closeDetail();
      showError(err instanceof ApiError ? err.message : "获取详情失败");
    } finally {
      if (isLatest()) setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (!applicationParam) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (detailApplication) closeDetail();
      return;
    }
    if (detailApplication?.id === applicationParam) return;
    void viewDetail({ id: applicationParam } as Application);
    // 仅在 URL 参数变化时触发；viewDetail 内部状态变化不应重新拉取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationParam]);

  // 下载简历：优先 fetch+blob（能提示 409/401），OSS 跨域失败时回退新标签页
  const downloadResume = async (application: Application) => {
    const url = `/api/admin/applications/${application.id}/resume`;
    setDownloadingId(application.id);
    try {
      await downloadFromUrl(url, application.resumeFileName ?? "resume.pdf");
    } catch (err) {
      if (err instanceof ApiError) {
        showError(err.message);
      } else {
        // OSS 签名地址跨域时 fetch 可能被 CORS 拦截；回退浏览器直接下载
        // 用 <a> 而不是 window.open，避免异步回调里被弹窗拦截
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.target = "_blank";
        anchor.rel = "noopener";
        anchor.click();
      }
    } finally {
      setDownloadingId(null);
    }
  };

  // 打开分类夹编辑弹窗
  const openFolderModal = (folder?: ApplicationFolder) => {
    if (folder) {
      setEditingFolder(folder);
      setFolderForm({ name: folder.name, description: folder.description || "" });
    } else {
      setEditingFolder(null);
      setFolderForm({ name: "", description: "" });
    }
    setShowFolderModal(true);
    setFolderNameError("");
  };

  // 保存分类夹
  const saveFolder = async () => {
    if (!folderForm.name.trim()) {
      setFolderNameError("请输入分类名称");
      return;
    }
    setFolderNameError("");

    setSavingFolder(true);
    try {
      if (editingFolder) {
        await apiPatch(`/api/admin/application-folders/${editingFolder.id}`, folderForm);
      } else {
        await apiPost("/api/admin/application-folders", folderForm);
      }
      success(editingFolder ? "分类已更新" : "分类已创建");
      setShowFolderModal(false);
      fetchFolders();
    } catch {
      showError("保存失败");
    } finally {
      setSavingFolder(false);
    }
  };

  // 删除分类夹
  const handleDeleteFolder = async () => {
    if (!deleteFolderTarget) return;

    setDeletingFolder(true);
    try {
      const submit = () => apiDelete(`/api/admin/application-folders/${deleteFolderTarget.id}`);
      try {
        await submit();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        await submit();
      }
      success("分类已删除");
      setDeleteFolderTarget(null);
      fetchFolders();
      if (folderFilter === deleteFolderTarget.id) {
        update({ folderId: null }, { replace: true });
      } else {
        // 该分类下的申请已变为未分类，刷新当前列表避免展示旧分类
        fetchApplications();
      }
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setDeletingFolder(false);
    }
  };

  // 更新申请的分类
  const updateApplicationFolder = async (application: Application, folderId: string | null) => {
    try {
      const updated = await apiPatch<Application>(`/api/admin/applications/${application.id}`, {
        folderId,
        expectedUpdatedAt: application.updatedAt,
      });
      success("分类已更新");
      fetchApplications();
      fetchFolders();
      if (detailApplication?.id === application.id) {
        const updatedFolder = folderId ? folders.find((f) => f.id === folderId) : null;
        setDetailApplication((prev) =>
          prev && prev.id === application.id
            ? {
                ...prev,
                folderId,
                folder: updatedFolder ? { id: updatedFolder.id, name: updatedFolder.name } : null,
                updatedAt: updated.updatedAt ?? prev.updatedAt,
              }
            : prev
        );
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "更新失败");
    }
  };

  const refreshAll = async () => {
    await Promise.all([fetchApplications(), fetchFolders(), fetchJobs()]);
  };

  // 表格列定义
  const columns: Column<Application>[] = [
    {
      key: "name",
      title: "申请人",
      width: "260px",
      render: (_, application) => (
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-medium text-brand-primary">
            {application.name.charAt(0)}
          </div>
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{application.name}</p>
            <p className="truncate text-xs text-ink-muted">{application.phone}</p>
          </div>
        </div>
      ),
    },
    {
      key: "job.title",
      title: "应聘职位",
      width: "240px",
      render: (_, application) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink/80" title={application.job.title}>
            {application.job.title}
          </p>
          <p className="truncate text-xs text-ink-muted" title={application.job.titleEn}>
            {application.job.titleEn}
          </p>
        </div>
      ),
    },
    {
      key: "folder.name",
      title: "分类",
      width: "120px",
      render: (_, application) =>
        application.folder ? (
          <Badge variant="secondary" className="max-w-full">
            <span className="min-w-0 truncate">{application.folder.name}</span>
          </Badge>
        ) : (
          <span className="text-sm text-ink-muted">—</span>
        ),
    },
    {
      key: "status",
      title: "状态",
      width: "100px",
      align: "center",
      render: (_, application) => {
        const badge = <StatusBadge domain="application" status={application.status} />;
        if (!canWrite) return badge;
        return (
          <InlineSelect
            value={application.status}
            options={APPLICATION_STATUSES.map((status) => ({
              value: status,
              label: getStatusLabel("application", status),
            }))}
            onChange={(next) => void changeInlineStatus(application, next)}
            ariaLabel={`更新 ${application.name} 的状态`}
            pending={inlineStatusId === application.id}
          >
            {badge}
          </InlineSelect>
        );
      },
    },
    {
      key: "createdAt",
      title: "申请时间",
      width: "150px",
      render: (_, application) => (
        <span className="text-sm text-ink-muted">{formatDate(application.createdAt)}</span>
      ),
    },
    {
      key: "updatedAt",
      title: "最近处理",
      width: "150px",
      render: (_, application) => (
        <span className="text-sm text-ink-muted">{formatDate(application.updatedAt)}</span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "140px",
      align: "right",
      render: (_, application) => (
        <div className="flex items-center justify-end gap-1">
          <Tooltip content="查看详情" side="top">
            <IconButton
              label={`查看 ${application.name} 的简历`}
              onClick={() => void viewDetail(application)}
            >
              <Eye className="h-4 w-4" />
            </IconButton>
          </Tooltip>
          <Tooltip content={application.hasResume ? "下载简历" : "简历文件不存在"} side="top">
            <IconButton
              label={`下载 ${application.name} 的简历`}
              disabled={!application.hasResume || downloadingId === application.id}
              onClick={() => void downloadResume(application)}
            >
              <Download className="h-4 w-4" />
            </IconButton>
          </Tooltip>
          {canDelete && (
            <Tooltip content="删除" side="top">
              <IconButton
                label={`删除 ${application.name} 的申请`}
                variant="danger"
                onClick={() => setDeleteTarget(application)}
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
      {/* 头部 */}
      <PageHeader
        title="简历管理"
        description={
          <>
            共 {total} 份简历
            {pendingCount > 0 && (
              <span className="ml-2 text-brand-primary">({pendingCount} 份待处理)</span>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel="简历视图"
              value={viewMode}
              onChange={(next) =>
                update(next === "board" ? { view: "board", status: null } : { view: null }, {
                  replace: true,
                })
              }
              options={[
                { value: "list", label: "列表" },
                { value: "board", label: "看板" },
              ]}
            />
            {canExport && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Download className="h-4 w-4" />}
                loading={exporting}
                onClick={() => void exportCandidates()}
              >
                导出
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={() => void refreshAll()}
              loading={loading}
            >
              刷新
            </Button>
          </div>
        }
      />

      {/* 筛选栏 */}
      <PanelCard padding="none">
        {(folders.length > 0 || canWrite) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-4">
            <span className="mr-1 text-sm text-ink-muted">分类</span>
            <button
              onClick={() => update({ folderId: null })}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors",
                folderFilter === "all"
                  ? "border-brand-primary bg-brand-primary text-white"
                  : "border-line bg-surface text-ink-secondary hover:border-brand-charcoal/25 hover:text-ink"
              )}
            >
              <Folder className="h-3.5 w-3.5" />
              全部
            </button>
            <button
              onClick={() => update({ folderId: "uncategorized" })}
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors",
                folderFilter === "uncategorized"
                  ? "border-brand-primary bg-brand-primary text-white"
                  : "border-line bg-surface text-ink-secondary hover:border-brand-charcoal/25 hover:text-ink"
              )}
            >
              <FileText className="h-3.5 w-3.5" />
              未分类
            </button>
            {folders.map((folder) => (
              <div key={folder.id} className="group relative">
                <button
                  onClick={() => update({ folderId: folder.id })}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors",
                    folderFilter === folder.id
                      ? "border-brand-primary bg-brand-primary text-white"
                      : "border-line bg-surface text-ink-secondary hover:border-brand-charcoal/25 hover:text-ink"
                  )}
                >
                  {folder.name}
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.5 text-xs tabular-nums",
                      folderFilter === folder.id
                        ? "bg-surface/20 text-white"
                        : "bg-surface-hover text-ink-muted"
                    )}
                  >
                    {folder.applicationCount}
                  </span>
                </button>
                <div className="absolute -right-1.5 -top-2 hidden items-center gap-0.5 group-focus-within:flex group-hover:flex max-md:flex">
                  {canWrite && (
                    <Tooltip content="编辑" side="top">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          openFolderModal(folder);
                        }}
                        aria-label={`编辑分类 ${folder.name}`}
                        className="rounded-full border border-line bg-surface p-1 text-ink-muted shadow-hairline transition-colors hover:text-ink"
                      >
                        <Edit2 className="h-3 w-3" />
                      </button>
                    </Tooltip>
                  )}
                  {canWrite && (
                    <Tooltip content="删除" side="top">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteFolderTarget(folder);
                        }}
                        aria-label={`删除分类 ${folder.name}`}
                        className="rounded-full border border-line bg-surface p-1 text-ink-muted shadow-hairline transition-colors hover:text-status-danger-fg"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Tooltip>
                  )}
                </div>
              </div>
            ))}
            {canWrite && (
              <button
                type="button"
                onClick={() => openFolderModal()}
                className="flex items-center gap-1.5 rounded-full border border-dashed border-line-strong px-3 py-1 text-sm text-ink-muted transition-colors hover:border-brand-primary hover:text-brand-primary"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                新建分类
              </button>
            )}
          </div>
        )}

        <div className="p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center">
            <AdminSearchInput
              value={searchParam ?? ""}
              onCommit={(next) => update({ search: next || null }, { replace: true })}
              ariaLabel="搜索姓名、完整手机号"
              placeholder="搜索姓名、完整手机号..."
              className="md:max-w-sm md:flex-1"
            />

            <div className="flex flex-col gap-2 sm:flex-row md:ml-auto">
              {viewMode !== "board" && (
                <div className="w-full sm:w-36">
                  <Select
                    aria-label="按状态筛选"
                    options={[
                      { value: "all", label: "全部状态" },
                      ...APPLICATION_STATUSES.map((value) => ({
                        value,
                        label: getStatusLabel("application", value),
                      })),
                    ]}
                    value={statusFilter}
                    onChange={(e) => update({ status: e.target.value })}
                  />
                </div>
              )}
              {canReadJobs && (
                <div className="w-full sm:w-44">
                  <Select
                    aria-label="按职位筛选"
                    options={[
                      { value: "all", label: "全部职位" },
                      ...jobs.map((job) => ({ value: job.id, label: job.title })),
                    ]}
                    value={jobFilter}
                    onChange={(e) => update({ jobId: e.target.value })}
                  />
                </div>
              )}
              <DateRangeFilter
                from={dateFrom}
                to={dateTo}
                onChange={({ from, to }) => update({ dateFrom: from || null, dateTo: to || null })}
              />
            </div>
          </div>
        </div>
      </PanelCard>

      <FilterChips
        items={[
          ...(searchParam
            ? [
                {
                  key: "search",
                  label: `搜索：${searchParam}`,
                  onRemove: () => update({ search: null }, { replace: true }),
                },
              ]
            : []),
          ...(viewMode !== "board" && statusFilter !== "all"
            ? [
                {
                  key: "status",
                  label: `状态：${getStatusLabel("application", statusFilter)}`,
                  onRemove: () => update({ status: null }),
                },
              ]
            : []),
          ...(jobFilter !== "all"
            ? [
                {
                  key: "job",
                  label: `职位：${jobs.find((job) => job.id === jobFilter)?.title ?? jobFilter}`,
                  onRemove: () => update({ jobId: null }),
                },
              ]
            : []),
          ...(folderFilter !== "all"
            ? [
                {
                  key: "folder",
                  label: `分类夹：${
                    folders.find((folder) => folder.id === folderFilter)?.name ?? folderFilter
                  }`,
                  onRemove: () => update({ folderId: null }),
                },
              ]
            : []),
          ...(dateFrom || dateTo
            ? [
                {
                  key: "date",
                  label: `时间：${dateFrom || "不限"} ~ ${dateTo || "不限"}`,
                  onRemove: () => update({ dateFrom: null, dateTo: null }),
                },
              ]
            : []),
        ]}
        onClearAll={() =>
          update(
            {
              search: null,
              status: null,
              jobId: null,
              folderId: null,
              dateFrom: null,
              dateTo: null,
            },
            { replace: true }
          )
        }
      />

      {/* 申请列表 */}
      {viewMode === "board" && (
        <ApplicationBoard
          filters={{
            jobId: jobFilter !== "all" ? jobFilter : undefined,
            folderId: folderFilter !== "all" ? folderFilter : undefined,
            search: searchParam || undefined,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
          }}
          canWrite={canWrite}
          onOpen={(id) => void viewDetail({ id } as Application)}
          reloadKey={0}
        />
      )}
      {viewMode !== "board" &&
        (loadError ? (
          <ErrorState
            action={
              <Button variant="outline" size="sm" onClick={fetchApplications}>
                重试
              </Button>
            }
          />
        ) : (
          <DataTable
            columns={columns}
            data={applications}
            loading={loading}
            rowKey="id"
            stickyFirstColumn
            tableLayout="fixed"
            minWidth="1160px"
            emptyText="暂无简历申请"
            pagination={{
              page,
              pageSize: 20,
              total,
              onChange: (nextPage) => update({ page: String(nextPage) }, { resetPage: false }),
            }}
            rowProps={(application) => ({
              className: cn(
                "hover:bg-surface-muted",
                application.status === "pending" && "!bg-brand-primary/5 hover:!bg-brand-primary/10"
              ),
            })}
            mobileCard={(application) => {
              return (
                <PageStack className="gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-sm font-medium text-brand-primary">
                      {application.name.charAt(0)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate font-medium text-ink">{application.name}</p>
                        <StatusBadge domain="application" status={application.status} />
                      </div>
                      <p className="mt-0.5 truncate text-xs text-ink-muted">{application.phone}</p>
                      <p className="mt-1 truncate text-sm text-ink/80">{application.job.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                        {application.folder && (
                          <span className="inline-flex items-center gap-1 rounded bg-surface-active px-1.5 py-0.5">
                            <Tag className="h-3 w-3" />
                            {application.folder.name}
                          </span>
                        )}
                        <span>最近处理 {formatDate(application.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
                    <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                      <Clock className="h-3 w-3" />
                      申请 {formatDate(application.createdAt)}
                    </span>
                    <div className="flex items-center justify-end gap-1">
                      <Tooltip content="查看详情" side="top">
                        <IconButton
                          label={`查看 ${application.name} 的简历`}
                          onClick={() => void viewDetail(application)}
                        >
                          <Eye className="h-4 w-4" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip
                        content={application.hasResume ? "下载简历" : "简历文件不存在"}
                        side="top"
                      >
                        <IconButton
                          label={`下载 ${application.name} 的简历`}
                          disabled={!application.hasResume || downloadingId === application.id}
                          onClick={() => void downloadResume(application)}
                        >
                          <Download className="h-4 w-4" />
                        </IconButton>
                      </Tooltip>
                      {canDelete && (
                        <Tooltip content="删除" side="top">
                          <IconButton
                            label={`删除 ${application.name} 的申请`}
                            variant="danger"
                            onClick={() => setDeleteTarget(application)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                </PageStack>
              );
            }}
          />
        ))}

      {/* 分页（始终展示总数） */}
      {/* 详情抽屉 */}
      <Modal
        open={!!detailApplication}
        onClose={() => {
          closeDetail();
          closeApplicationUrl();
        }}
        title="简历详情"
        size="xl"
        variant="drawer"
        drawerStyle="floating"
        mobileFullScreen
        closeOnBackdrop={false}
        closeGuard={() =>
          !savingNotes &&
          guardCloseNotes(() => {
            closeDetail();
            closeApplicationUrl();
          })
        }
      >
        {detailApplication && detailLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-muted">
            <Spinner size="sm" />
            正在加载详情...
          </div>
        ) : detailApplication ? (
          <div className="space-y-5">
            {/* 候选人概览 */}
            <div className="flex flex-wrap items-start gap-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-primary/10 text-xl font-medium text-brand-primary">
                {detailApplication.name.charAt(0)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-medium text-ink">{detailApplication.name}</span>
                  <StatusBadge domain="application" status={detailApplication.status} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-ink-muted">
                  <span className="flex items-center gap-1">
                    <User className="h-4 w-4" />
                    {detailApplication.phone}
                    {detailApplication.canViewSensitive &&
                      detailApplication.phone.includes("*") &&
                      !phoneRevealed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={revealingPhone}
                          onClick={() => void revealPhone()}
                        >
                          查看完整
                        </Button>
                      )}
                    {phoneRevealed && (
                      <>
                        <button
                          type="button"
                          onClick={hidePhone}
                          className="text-xs text-brand-primary hover:underline"
                        >
                          隐藏
                        </button>
                        <span className="text-xs text-ink-muted">
                          {Math.floor(phoneRevealRemaining / 60)}:
                          {String(phoneRevealRemaining % 60).padStart(2, "0")} 后自动隐藏
                        </span>
                      </>
                    )}
                  </span>
                  <span className="flex min-w-0 items-center gap-1">
                    <Briefcase className="h-4 w-4 shrink-0" />
                    <span className="truncate">{detailApplication.job.title}</span>
                    {detailApplication.job.titleEn && (
                      <span className="truncate text-ink-faint">
                        · {detailApplication.job.titleEn}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-1">
                    <Clock className="h-4 w-4" />
                    申请于 {formatDate(detailApplication.createdAt)}
                  </span>
                </div>
                {(detailApplication.job.location ||
                  detailApplication.job.type ||
                  (detailApplication.jobTitleSnapshot &&
                    detailApplication.jobTitleSnapshot !== detailApplication.job.title)) && (
                  <p className="mt-1 text-xs text-ink-muted">
                    {[
                      detailApplication.job.location,
                      detailApplication.job.type &&
                        (JOB_TYPE_LABELS[detailApplication.job.type] ?? detailApplication.job.type),
                      detailApplication.jobTitleSnapshot &&
                      detailApplication.jobTitleSnapshot !== detailApplication.job.title
                        ? `投递时职位：${detailApplication.jobTitleSnapshot}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
              </div>
              {canWrite && (
                <div className="shrink-0">
                  <RecordAccountLinkControl
                    kind="application"
                    recordId={detailApplication.id}
                    userId={detailApplication.userId}
                    onChanged={(userId) => {
                      setDetailApplication((current) => (current ? { ...current, userId } : null));
                      void fetchApplications();
                    }}
                  />
                </div>
              )}
            </div>

            {/* 简历文件 */}
            <div className="rounded-control bg-surface-muted px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={<Download className="h-4 w-4" />}
                  onClick={() => void downloadResume(detailApplication)}
                  loading={downloadingId === detailApplication.id}
                  disabled={!detailApplication.hasResume || downloadingId === detailApplication.id}
                >
                  下载简历
                </Button>
                {detailApplication.hasResume &&
                  detailApplication.resumeFileName?.toLowerCase().endsWith(".pdf") && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        window.open(
                          `/api/admin/applications/${detailApplication.id}/resume?inline=1`,
                          "_blank",
                          "noopener,noreferrer"
                        )
                      }
                    >
                      预览简历
                    </Button>
                  )}
                {detailApplication.resumeFileName && (
                  <span
                    className="min-w-0 flex-1 truncate text-xs text-ink-muted"
                    title={detailApplication.resumeFileName}
                  >
                    {detailApplication.resumeFileName}
                    {formatFileSize(detailApplication.resumeSize) && (
                      <span className="ml-1.5 text-ink-faint">
                        {formatFileSize(detailApplication.resumeSize)}
                      </span>
                    )}
                  </span>
                )}
              </div>
              {!detailApplication.hasResume && (
                <p className="mt-2 text-sm text-status-warning-fg">简历文件不存在或已被清理。</p>
              )}
            </div>

            {/* 状态更新 */}
            <div>
              <p className="mb-2 text-sm font-medium text-ink">更新状态</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="更新申请状态">
                {APPLICATION_STATUSES.map((key) => (
                  <button
                    key={key}
                    onClick={() => updateStatus(detailApplication, key)}
                    disabled={!canWrite || detailApplication.status === key}
                    aria-pressed={detailApplication.status === key}
                    className={cn(
                      "rounded-full px-4 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed",
                      detailApplication.status === key
                        ? "bg-brand-primary text-white"
                        : "bg-surface-active text-ink-secondary hover:bg-surface-hover disabled:opacity-60"
                    )}
                  >
                    {getStatusLabel("application", key)}
                  </button>
                ))}
              </div>
            </div>

            {/* 分类夹 */}
            <div>
              <p className="mb-2 text-sm font-medium text-ink">分类</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="申请分类">
                <button
                  onClick={() => updateApplicationFolder(detailApplication, null)}
                  disabled={!canWrite || !detailApplication.folderId}
                  aria-pressed={!detailApplication.folderId}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed",
                    !detailApplication.folderId
                      ? "bg-brand-primary text-white"
                      : "bg-surface-active text-ink-secondary hover:bg-surface-hover disabled:opacity-60"
                  )}
                >
                  未分类
                </button>
                {folders.map((folder) => (
                  <button
                    key={folder.id}
                    onClick={() => updateApplicationFolder(detailApplication, folder.id)}
                    disabled={!canWrite || detailApplication.folderId === folder.id}
                    aria-pressed={detailApplication.folderId === folder.id}
                    className={cn(
                      "rounded-full px-4 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed",
                      detailApplication.folderId === folder.id
                        ? "bg-brand-primary text-white"
                        : "bg-surface-active text-ink-secondary hover:bg-surface-hover disabled:opacity-60"
                    )}
                  >
                    {folder.name}
                  </button>
                ))}
              </div>
            </div>

            {/* 评价与标签 */}
            <div className="space-y-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-ink">候选人评价</h3>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select
                  label="评级"
                  value={evaluation.rating}
                  disabled={!canWrite}
                  onChange={(event) =>
                    setEvaluation((prev) => ({ ...prev, rating: event.target.value }))
                  }
                  options={[
                    { value: "", label: "未评级" },
                    ...[1, 2, 3, 4, 5].map((n) => ({
                      value: String(n),
                      label: `${"★".repeat(n)}`,
                    })),
                  ]}
                />
                <Input
                  label="标签（逗号分隔）"
                  value={evaluation.tags}
                  disabled={!canWrite}
                  onChange={(event) =>
                    setEvaluation((prev) => ({ ...prev, tags: event.target.value }))
                  }
                  placeholder="如：沟通优秀, 待复试"
                />
                <Input
                  label="来源"
                  value={evaluation.source}
                  disabled={!canWrite}
                  onChange={(event) =>
                    setEvaluation((prev) => ({ ...prev, source: event.target.value }))
                  }
                  placeholder="官网 / 内推 / 招聘平台"
                />
              </div>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  loading={savingEvaluation}
                  disabled={!canWrite}
                  onClick={() => void saveEvaluation()}
                >
                  保存评价
                </Button>
              </div>
            </div>

            {/* 面试安排 */}
            <div className="space-y-3 border-t border-line pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-ink">面试安排</h3>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canWrite}
                  onClick={() => {
                    setInterviewTimeError("");
                    setInterviewOpen(true);
                  }}
                >
                  安排面试
                </Button>
              </div>
              {(detailApplication.interviews ?? []).length === 0 ? (
                <p className="text-xs text-ink-muted">暂无面试安排</p>
              ) : (
                <ul className="divide-y divide-line">
                  {(detailApplication.interviews ?? []).map((interview) => (
                    <li
                      key={interview.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-medium">
                          {formatDate(interview.scheduledAt)} ·{" "}
                          {INTERVIEW_MODE_LABELS[interview.mode] ?? interview.mode}
                        </p>
                        <p className="truncate text-xs text-ink-muted">
                          {interview.interviewer || "未指定面试官"}{" "}
                          {interview.locationOrLink ? ` · ${interview.locationOrLink}` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <Badge
                          variant={
                            interview.result === "PASSED"
                              ? "success"
                              : interview.result === "FAILED"
                                ? "danger"
                                : "secondary"
                          }
                        >
                          {INTERVIEW_RESULT_LABELS[interview.result] ?? interview.result}
                        </Badge>
                        {canWrite && interview.result === "PENDING" && (
                          <>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void updateInterviewResult(interview.id, "PASSED")}
                            >
                              通过
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-status-danger-fg"
                              onClick={() => void updateInterviewResult(interview.id, "FAILED")}
                            >
                              未通过
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* 备注 */}
            <div className="border-t border-line pt-4">
              <h3 className="mb-2 text-sm font-medium text-ink">备注</h3>
              <Textarea
                aria-label="备注"
                value={editingNotes}
                onChange={(e) => setEditingNotes(e.target.value)}
                placeholder="添加备注信息..."
                rows={3}
                maxLength={5000}
                disabled={!canWrite}
              />
              <div className="mt-2 flex justify-end">
                <Button
                  size="sm"
                  onClick={saveNotes}
                  loading={savingNotes}
                  disabled={!canWrite || savingNotes}
                >
                  保存备注
                </Button>
              </div>
            </div>

            {/* 操作时间线 */}
            <CollapsiblePanel
              title="操作时间线"
              summary={
                (detailApplication.events ?? []).length > 0
                  ? `${(detailApplication.events ?? []).length} 条记录`
                  : "暂无记录"
              }
            >
              {(detailApplication.events ?? []).length === 0 ? (
                <p className="text-xs text-ink-muted">暂无记录</p>
              ) : (
                <ul className="space-y-1.5 text-xs text-ink-muted">
                  {(detailApplication.events ?? []).slice(0, 20).map((event) => (
                    <li key={event.id}>
                      <span className="font-medium text-ink">
                        {APPLICATION_EVENT_LABELS[event.type] ?? event.type}
                      </span>
                      {event.toStatus ? ` · ${getStatusLabel("application", event.toStatus)}` : ""}{" "}
                      · {formatDate(event.createdAt)}
                    </li>
                  ))}
                </ul>
              )}
            </CollapsiblePanel>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={interviewOpen}
        onClose={() => {
          if (!interviewSaving) setInterviewOpen(false);
        }}
        title="安排面试"
        size="md"
        closeOnBackdrop={!interviewSaving}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={interviewSaving}
              onClick={() => setInterviewOpen(false)}
            >
              取消
            </Button>
            <Button loading={interviewSaving} onClick={() => void createInterview()}>
              确认安排
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Input
            label="面试时间"
            type="datetime-local"
            value={interviewForm.scheduledAt}
            onChange={(event) => {
              setInterviewForm((prev) => ({ ...prev, scheduledAt: event.target.value }));
              if (interviewTimeError) setInterviewTimeError("");
            }}
            error={interviewTimeError || undefined}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="时长（分钟）"
              type="number"
              min={15}
              max={480}
              value={interviewForm.durationMinutes}
              onChange={(event) =>
                setInterviewForm((prev) => ({ ...prev, durationMinutes: event.target.value }))
              }
            />
            <Select
              label="方式"
              value={interviewForm.mode}
              onChange={(event) =>
                setInterviewForm((prev) => ({ ...prev, mode: event.target.value }))
              }
              options={[
                { value: "VIDEO", label: "视频" },
                { value: "ONSITE", label: "现场" },
                { value: "PHONE", label: "电话" },
              ]}
            />
          </div>
          <Input
            label="面试官"
            value={interviewForm.interviewer}
            onChange={(event) =>
              setInterviewForm((prev) => ({ ...prev, interviewer: event.target.value }))
            }
          />
          <Input
            label="地点 / 会议链接"
            value={interviewForm.locationOrLink}
            onChange={(event) =>
              setInterviewForm((prev) => ({ ...prev, locationOrLink: event.target.value }))
            }
          />
          <Textarea
            label="面试备注"
            value={interviewForm.note}
            onChange={(event) =>
              setInterviewForm((prev) => ({ ...prev, note: event.target.value }))
            }
            rows={3}
          />
        </div>
      </Modal>

      {/* 删除确认 */}
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="确认删除"
        description={`确定要删除「${deleteTarget?.name}」的简历申请吗？此操作无法撤销。`}
        confirmText="删除"
        loading={deleting}
        type="danger"
      />

      {/* 分类夹编辑弹窗 */}
      <Modal
        open={showFolderModal}
        onClose={() => setShowFolderModal(false)}
        title={editingFolder ? "编辑分类" : "新建分类"}
        closeOnBackdrop={false}
        closeGuard={() => !savingFolder && guardCloseFolder(() => setShowFolderModal(false))}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              onClick={() => {
                guardCloseFolder(() => setShowFolderModal(false));
              }}
              disabled={savingFolder}
            >
              取消
            </Button>
            <Button onClick={saveFolder} loading={savingFolder}>
              {editingFolder ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Input
            label="分类名称"
            data-autofocus
            value={folderForm.name}
            onChange={(e) => {
              setFolderForm({ ...folderForm, name: e.target.value });
              if (folderNameError) setFolderNameError("");
            }}
            placeholder="如：优秀候选人、待面试等"
            error={folderNameError || undefined}
            required
          />
          <Textarea
            label="描述（可选）"
            value={folderForm.description}
            onChange={(e) => setFolderForm({ ...folderForm, description: e.target.value })}
            placeholder="添加分类说明..."
            rows={2}
          />
        </div>
      </Modal>

      {/* 删除分类夹确认 */}
      <ConfirmDialog
        open={!!deleteFolderTarget}
        onClose={() => setDeleteFolderTarget(null)}
        onConfirm={handleDeleteFolder}
        title="确认删除分类"
        description={`确定要删除分类「${deleteFolderTarget?.name}」吗？分类下的申请不会被删除，会变为未分类状态。`}
        confirmText="删除"
        loading={deletingFolder}
        type="danger"
      />

      {totpModal}
    </PageStack>
  );
}

export default function AdminApplicationsPage() {
  return (
    <RequirePermission permission="applications:read">
      <AdminApplicationsContent />
    </RequirePermission>
  );
}
