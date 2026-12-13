"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  FileText,
  Headphones,
  ImagePlus,
  Loader2,
  Lock,
  MoreHorizontal,
  PackagePlus,
  RefreshCw,
  Search,
  Send,
  UserRound,
  X,
  XCircle,
} from "lucide-react";
import {
  AdminSearchInput,
  DescriptionItem,
  DescriptionList,
  InlineError,
  PageStack,
  RequirePermission,
} from "@/components/admin";
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { UserDetailDrawer } from "@/components/admin/users/UserDetailDrawer";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dropdown } from "@/components/ui/Dropdown";
import { Empty } from "@/components/ui/Empty";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { useConfirmDialog } from "@/components/ui/ConfirmProvider";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { apiGet, ApiError, apiPatch, apiPost } from "@/lib/api-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type ConversationStatus = "AI_ACTIVE" | "HUMAN_REQUESTED" | "HUMAN_ACTIVE" | "CLOSED";

interface ConversationItem {
  id: string;
  status: ConversationStatus;
  adminUnreadCount: number;
  handoffRequestedAt: string | null;
  lastMessageAt: string;
  latestReportId: string | null;
  assignedAdminId: string | null;
  user: {
    id: string;
    nickname: string | null;
    avatar: string | null;
    phone: string;
    status: string;
    membershipLevel: string;
  };
  lastMessage: {
    senderType: string;
    content: string;
    createdAt: string;
  } | null;
}

interface ProductCardView {
  id: string;
  name: string;
  category: string;
  price: string;
  image: string;
  capacity?: string;
  benefits: string[];
}

interface AdminProductSearchItem {
  id: string;
  name: string;
  price: string;
  capacity: string | null;
  category: string;
  image: string | null;
}

interface ConversationMessage {
  id: string;
  senderType: string;
  adminId: string | null;
  adminName?: string | null;
  content: string;
  metadata: Record<string, unknown> | null;
  productCards?: {
    version: number;
    catalogVersion: string;
    items: ProductCardView[];
  } | null;
  attachments?: {
    id: string;
    type: "image";
    url: string;
    width: number;
    height: number;
  }[];
  createdAt: string;
}

interface ConversationDetail {
  conversation: {
    id: string;
    status: ConversationStatus;
    latestReportId: string | null;
    lastMessageAt: string;
    lastUserMessageAt: string | null;
    lastAdminMessageAt: string | null;
    handoffRequestedAt: string | null;
    assignedAdminId: string | null;
    assignedAdminName: string | null;
    adminUnreadCount: number;
    userUnreadCount: number;
    aiGenerating: boolean;
    aiGeneratingAt: string | null;
  };
  user: ConversationItem["user"];
  messages: ConversationMessage[];
  history: { hasMore: boolean; nextCursor: string | null };
  markedRead?: boolean;
  actions: { canReply: boolean; canClose: boolean; canResumeAi: boolean };
}

interface AdvisorProfilePayload {
  profile: Record<string, string>;
  lastReportId: string | null;
  lastPlan: string | null;
  stageStartedAt: string | null;
  followUpAt: string | null;
  updatedAt: string | null;
}

interface PendingChatAttachment {
  /** 上传完成后的附件 id；为空表示仍在上传或上传失败 */
  id: string | null;
  previewUrl: string;
  width: number;
  height: number;
  uploading: boolean;
  error: boolean;
}

const STATUS_LABELS: Record<ConversationStatus, string> = {
  AI_ACTIVE: "AI 顾问",
  HUMAN_REQUESTED: "待人工",
  HUMAN_ACTIVE: "人工接待",
  CLOSED: "已结束",
};

const STATUS_TONES: Record<ConversationStatus, "success" | "warning" | "info" | "secondary"> = {
  AI_ACTIVE: "success",
  HUMAN_REQUESTED: "warning",
  HUMAN_ACTIVE: "info",
  CLOSED: "secondary",
};

const SENDER_LABELS: Record<string, string> = {
  USER: "用户",
  AI: "AI 顾问",
  ADMIN: "人工顾问",
  SYSTEM: "系统",
};

const MEMBERSHIP_LABELS: Record<string, string> = {
  REGULAR: "普通会员",
  SILVER: "银卡会员",
  GOLD: "金卡会员",
  DIAMOND: "钻石会员",
};

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "HUMAN_REQUESTED", label: "待人工" },
  { value: "HUMAN_ACTIVE", label: "人工接待" },
  { value: "AI_ACTIVE", label: "AI 顾问" },
  { value: "CLOSED", label: "已结束" },
];

function statusBadge(status: ConversationStatus) {
  return (
    <Badge variant={STATUS_TONES[status] ?? "secondary"} size="sm">
      {STATUS_LABELS[status] ?? status}
    </Badge>
  );
}

function messageTone(senderType: string) {
  if (senderType === "USER") return "bg-surface-muted text-ink";
  if (senderType === "ADMIN") return "bg-brand-primary text-white";
  if (senderType === "AI") return "bg-surface-subtle text-ink ring-1 ring-line-subtle";
  return "bg-status-warning-soft text-status-warning-strong";
}

function dateKeyOf(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function formatDaySeparator(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(date, now)) return "今天";
  if (sameDay(date, yesterday)) return "昨天";
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function formatMessageTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export default function AdminCustomerServicePage() {
  return (
    <RequirePermission permission="support:conversations:read">
      <AdminCustomerServiceContent />
    </RequirePermission>
  );
}

function AdminCustomerServiceContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { can, id: currentAdminId } = useAdminPermissions();
  const { success, error: showError } = useToast();
  const confirmDialog = useConfirmDialog();
  const canWrite = can("support:conversations:write");
  const canReadProfile = can("advisor:profile:read");
  const canReadReport = can("advisor:report:read");
  const canReadUsers = can("users:read");

  const pageParam = Number(searchParams.get("page"));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const statusParam = searchParams.get("status") ?? "all";
  const status = STATUS_FILTERS.some((filter) => filter.value === statusParam)
    ? statusParam
    : "all";
  const unreadOnly = searchParams.get("unread") === "1";
  const search = searchParams.get("search") ?? "";

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value === null || value === "" || (key === "status" && value === "all")) {
          params.delete(key);
        } else {
          params.set(key, value);
        }
      });
      if (!("page" in updates)) params.delete("page");
      router.replace(`/admin/customer-service?${params.toString()}`, { scroll: false });
    },
    [searchParams, router]
  );

  // 会话选中状态写入 URL（刷新/分享可恢复），不重置分页与筛选。
  // 使用 window.location 读取当前查询串，保持回调身份稳定（避免轮询/选中互相触发重渲染）。
  const setConversationParam = useCallback(
    (id: string | null) => {
      const params = new URLSearchParams(
        typeof window !== "undefined" ? window.location.search : ""
      );
      if (id) params.set("conversation", id);
      else params.delete("conversation");
      const qs = params.toString();
      router.replace(`/admin/customer-service${qs ? `?${qs}` : ""}`, { scroll: false });
    },
    [router]
  );

  const [items, setItems] = useState<ConversationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ unread: 0, handoff: 0 });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [listStale, setListStale] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(
    () => searchParams.get("conversation") || null
  );
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [detailStale, setDetailStale] = useState(false);
  const [history, setHistory] = useState<{ hasMore: boolean; nextCursor: string | null }>({
    hasMore: false,
    nextCursor: null,
  });
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<PendingChatAttachment | null>(null);
  const [selectedProducts, setSelectedProducts] = useState<ProductCardView[]>([]);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [productSearch, setProductSearch] = useState("");
  const [productResults, setProductResults] = useState<AdminProductSearchItem[]>([]);
  const [productLoading, setProductLoading] = useState(false);
  const [productError, setProductError] = useState("");
  const productSearchSeqRef = useRef(0);

  const [profile, setProfile] = useState<AdvisorProfilePayload | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");

  const [userDetailUserId, setUserDetailUserId] = useState<string | null>(null);

  const messagesRef = useRef<HTMLDivElement>(null);

  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const profileSeqRef = useRef(0);
  const selectedIdRef = useRef<string | null>(selectedId);
  const prevSelectedIdRef = useRef<string | null>(selectedId);
  const markReadOnNextFetchRef = useRef(false);
  const readMarkedRef = useRef(false);
  const loadedEarlierRef = useRef(false);
  const messagesAtBottomRef = useRef(true);
  const lastConversationIdRef = useRef<string | null>(null);
  const preserveScrollRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const suppressScrollReadRef = useRef(false);
  const scrollReadTimerRef = useRef<number | null>(null);
  const draftsRef = useRef<Record<string, string>>({});
  const replyRef = useRef("");
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const pendingAttachmentUrlRef = useRef<string | null>(null);
  const pendingAttachmentFileRef = useRef<File | null>(null);
  const attachmentUploadSeqRef = useRef(0);
  const failedSendRef = useRef<{
    conversationId: string;
    content: string;
    attachmentId: string | null;
    productIds: string[];
    clientMessageId: string;
  } | null>(null);
  const renewingAttachmentsRef = useRef<Set<string>>(new Set());

  const clearPendingAttachment = useCallback(() => {
    attachmentUploadSeqRef.current += 1;
    if (pendingAttachmentUrlRef.current) {
      URL.revokeObjectURL(pendingAttachmentUrlRef.current);
      pendingAttachmentUrlRef.current = null;
    }
    pendingAttachmentFileRef.current = null;
    setPendingAttachment(null);
    if (attachmentInputRef.current) attachmentInputRef.current.value = "";
  }, []);

  const clearSelectedProducts = useCallback(() => {
    setSelectedProducts([]);
    setProductPickerOpen(false);
    setProductSearch("");
    setProductResults([]);
    setProductError("");
  }, []);

  useEffect(() => {
    return () => {
      if (pendingAttachmentUrlRef.current) {
        URL.revokeObjectURL(pendingAttachmentUrlRef.current);
        pendingAttachmentUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!productPickerOpen) return;
    const seq = ++productSearchSeqRef.current;
    const timer = window.setTimeout(() => {
      if (seq !== productSearchSeqRef.current) return;
      setProductLoading(true);
      setProductError("");
      apiGet<{ products: AdminProductSearchItem[] }>("/api/admin/customer-service/products", {
        q: productSearch.trim() || undefined,
        limit: 12,
      })
        .then((data) => {
          if (seq !== productSearchSeqRef.current) return;
          setProductResults(data.products ?? []);
        })
        .catch((error) => {
          if (seq !== productSearchSeqRef.current) return;
          setProductResults([]);
          setProductError(error instanceof Error ? error.message : "搜索产品失败");
        })
        .finally(() => {
          if (seq === productSearchSeqRef.current) setProductLoading(false);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [productPickerOpen, productSearch]);

  const refreshNavCounts = useCallback(() => {
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, []);

  const renewAttachment = useCallback(
    async (attachmentId: string) => {
      if (renewingAttachmentsRef.current.has(attachmentId)) return;
      renewingAttachmentsRef.current.add(attachmentId);
      try {
        const data = await apiGet<{ url: string }>(
          `/api/admin/customer-service/attachments/${encodeURIComponent(attachmentId)}/renew`
        );
        if (!data?.url) return;
        setDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: prev.messages.map((message) =>
              message.attachments?.some((attachment) => attachment.id === attachmentId)
                ? {
                    ...message,
                    attachments: message.attachments.map((attachment) =>
                      attachment.id === attachmentId
                        ? { ...attachment, url: data.url }
                        : attachment
                    ),
                  }
                : message
            ),
          };
        });
      } catch (error) {
        showError(error instanceof Error ? error.message : "图片刷新失败");
      } finally {
        renewingAttachmentsRef.current.delete(attachmentId);
      }
    },
    [showError]
  );

  const uploadAttachmentFile = useCallback(
    async (file: File) => {
      if (!detail) {
        showError("请先选择会话");
        return;
      }
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
        showError("仅支持 JPG / PNG / WebP 图片");
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        showError("图片不能超过 5MB");
        return;
      }

      // 替换待发送图片：先释放旧预览
      attachmentUploadSeqRef.current += 1;
      if (pendingAttachmentUrlRef.current) {
        URL.revokeObjectURL(pendingAttachmentUrlRef.current);
      }
      const previewUrl = URL.createObjectURL(file);
      pendingAttachmentUrlRef.current = previewUrl;
      pendingAttachmentFileRef.current = file;
      const seq = attachmentUploadSeqRef.current;
      const conversationId = detail.conversation.id;
      setPendingAttachment({
        id: null,
        previewUrl,
        width: 0,
        height: 0,
        uploading: true,
        error: false,
      });

      try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("conversationId", conversationId);
        const data = await apiPost<{
          attachment: { id: string; width: number; height: number };
        }>("/api/admin/customer-service/upload", formData, { timeoutMs: 60000 });
        if (seq !== attachmentUploadSeqRef.current) return;
        pendingAttachmentFileRef.current = null;
        setPendingAttachment({
          id: data.attachment.id,
          previewUrl,
          width: data.attachment.width,
          height: data.attachment.height,
          uploading: false,
          error: false,
        });
      } catch (error) {
        if (seq !== attachmentUploadSeqRef.current) return;
        setPendingAttachment({
          id: null,
          previewUrl,
          width: 0,
          height: 0,
          uploading: false,
          error: true,
        });
        showError(error instanceof Error ? error.message : "图片上传失败，请重试");
      }
    },
    [detail, showError]
  );

  const retryPendingAttachment = useCallback(() => {
    const file = pendingAttachmentFileRef.current;
    if (file) void uploadAttachmentFile(file);
  }, [uploadAttachmentFile]);

  const handleAttachmentInput = useCallback(
    (files: FileList | null) => {
      const file = files?.[0];
      if (file) void uploadAttachmentFile(file);
    },
    [uploadAttachmentFile]
  );

  const fetchList = useCallback(
    async (options: { silent?: boolean } = {}) => {
      const seq = ++listSeqRef.current;
      if (!options.silent) setListLoading(true);
      try {
        const data = await apiGet<{
          items: ConversationItem[];
          pagination: { total: number; totalPages?: number };
          counts: { unread: number; handoff: number };
        }>("/api/admin/customer-service/conversations", {
          page,
          pageSize: 20,
          status: status === "all" ? undefined : status,
          unread: unreadOnly ? "unread" : undefined,
          search: search.trim() || undefined,
        });
        if (seq !== listSeqRef.current) return;
        setItems(data.items);
        setTotal(data.pagination.total);
        setCounts(data.counts ?? { unread: 0, handoff: 0 });
        setListError(false);
        setListStale(false);

        // 页码越界时收敛到最后一页
        const totalPages = data.pagination.totalPages ?? 0;
        if (totalPages > 0 && page > totalPages) {
          updateParams({ page: String(totalPages) });
          return;
        }

        const current = selectedIdRef.current;
        const keepsCurrent =
          current && data.items.some((item) => item.id === current) ? current : null;
        const isDesktop =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(min-width: 1280px)").matches;
        // 草稿/发送中不因筛选或分页变化自动切走当前会话，避免打断客服输入。
        const keepForDraft = Boolean(current && replyRef.current.trim());
        const next =
          keepsCurrent ?? (keepForDraft ? current : isDesktop ? (data.items[0]?.id ?? null) : null);
        if (next !== current) {
          selectedIdRef.current = next;
          setSelectedId(next);
          setConversationParam(next);
        }
      } catch {
        if (seq !== listSeqRef.current) return;
        if (!options.silent) {
          setListError(true);
          showError("获取客服会话失败");
        } else {
          setListStale(true);
        }
      } finally {
        if (!options.silent && seq === listSeqRef.current) setListLoading(false);
      }
    },
    [page, status, unreadOnly, search, showError, updateParams, setConversationParam]
  );

  const fetchDetail = useCallback(
    async (id: string, options: { silent?: boolean; markRead?: boolean; before?: string } = {}) => {
      const seq = ++detailSeqRef.current;
      if (!options.silent) setDetailLoading(true);
      try {
        const query = new URLSearchParams();
        if (options.before) query.set("before", options.before);
        if (options.markRead) query.set("markRead", "1");
        if (options.before) query.set("limit", "50");
        const suffix = query.toString() ? `?${query.toString()}` : "";
        const data = await apiGet<ConversationDetail>(
          `/api/admin/customer-service/conversations/${id}${suffix}`
        );
        if (seq !== detailSeqRef.current || selectedIdRef.current !== id) return;
        if (data.markedRead) {
          readMarkedRef.current = true;
          refreshNavCounts();
        } else if (data.conversation.adminUnreadCount > 0) {
          // 轮询期间又来了新消息：允许下一次用户交互重新标记已读
          readMarkedRef.current = false;
        }
        setDetail((prev) => {
          if (options.before && prev && prev.conversation.id === id) {
            const existingIds = new Set(prev.messages.map((message) => message.id));
            const prepend = data.messages.filter((message) => !existingIds.has(message.id));
            return { ...data, messages: [...prepend, ...prev.messages] };
          }
          if (options.silent && prev && prev.conversation.id === id && loadedEarlierRef.current) {
            const firstIncomingAt = data.messages[0]?.createdAt ?? "";
            const incomingIds = new Set(data.messages.map((message) => message.id));
            const older = prev.messages.filter(
              (message) =>
                message.createdAt &&
                !incomingIds.has(message.id) &&
                (!firstIncomingAt || message.createdAt < firstIncomingAt)
            );
            return { ...data, messages: [...older, ...data.messages] };
          }
          return data;
        });
        const nextHistory = data.history ?? { hasMore: false, nextCursor: null };
        if (options.before) {
          setHistory(nextHistory);
          loadedEarlierRef.current = true;
        } else if (!options.silent) {
          setHistory(nextHistory);
          loadedEarlierRef.current = false;
        } else if (!loadedEarlierRef.current) {
          setHistory(nextHistory);
        }
        setDetailError(false);
        setDetailStale(false);
      } catch (error) {
        if (seq !== detailSeqRef.current || selectedIdRef.current !== id) return;
        if (options.markRead) readMarkedRef.current = false;
        if (options.before) preserveScrollRef.current = null;
        if (error instanceof ApiError && error.status === 404) {
          // 会话已被删除/权限变更：退出当前会话，避免 URL 停留在无效 id
          selectedIdRef.current = null;
          setSelectedId(null);
          setConversationParam(null);
          setDetail(null);
          setDetailError(false);
          setDetailStale(false);
          return;
        }
        if (!options.silent) {
          setDetailError(true);
          showError("获取会话详情失败");
        } else {
          setDetailStale(true);
        }
      } finally {
        if (!options.silent && seq === detailSeqRef.current) setDetailLoading(false);
      }
    },
    [refreshNavCounts, showError, setConversationParam]
  );

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    deferInEffect(fetchList);
  }, [fetchList]);

  useEffect(() => {
    deferInEffect(() => {
      const previousId = prevSelectedIdRef.current;
      if (previousId && previousId !== selectedId) {
        draftsRef.current[previousId] = replyRef.current;
      }
      prevSelectedIdRef.current = selectedId;
      clearPendingAttachment();
      clearSelectedProducts();
      const draft = selectedId ? (draftsRef.current[selectedId] ?? "") : "";
      replyRef.current = draft;
      setReply(draft);
      setDetail(null);
      setDetailError(false);
      setDetailStale(false);
      setHistory({ hasMore: false, nextCursor: null });
      setLoadingEarlier(false);
      loadedEarlierRef.current = false;
      readMarkedRef.current = false;
      messagesAtBottomRef.current = true;
      setHasNewBelow(false);
      preserveScrollRef.current = null;
      profileSeqRef.current += 1;
      setProfileLoading(false);
      const markRead = markReadOnNextFetchRef.current;
      markReadOnNextFetchRef.current = false;
      if (!selectedId) {
        setProfile(null);
        return;
      }
      setProfile(null);
      setProfileError("");
      void fetchDetail(selectedId, { markRead });
    });
  }, [selectedId, fetchDetail, clearPendingAttachment, clearSelectedProducts]);

  // 列表低频轮询（15s）；详情高频轮询（8s）；仅页面可见时请求
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchList({ silent: true });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [fetchList]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchDetail(selectedId, { silent: true });
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [selectedId, fetchDetail]);

  // 回到标签页立即补一次刷新，避免等待轮询间隔
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      void fetchList({ silent: true });
      const id = selectedIdRef.current;
      if (id) void fetchDetail(id, { silent: true });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [fetchList, fetchDetail]);

  const markCurrentReadOnce = useCallback(() => {
    const id = selectedIdRef.current;
    if (!id || readMarkedRef.current) return;
    readMarkedRef.current = true;
    void fetchDetail(id, { silent: true, markRead: true });
  }, [fetchDetail]);

  const handleMessagesScroll = useCallback(() => {
    const node = messagesRef.current;
    if (!node) return;
    messagesAtBottomRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    if (messagesAtBottomRef.current) setHasNewBelow(false);
    // 程序化滚动（自动贴底/加载更早定位）不算用户“阅读”动作
    if (!suppressScrollReadRef.current) markCurrentReadOnce();
  }, [markCurrentReadOnce]);

  const scrollToBottom = useCallback(() => {
    const node = messagesRef.current;
    if (!node) return;
    messagesAtBottomRef.current = true;
    setHasNewBelow(false);
    node.scrollTop = node.scrollHeight;
  }, []);

  // 新消息到达：仅在用户停留底部时跟随；加载更早消息时恢复原阅读位置
  // 同时依赖「最后一条消息 id」：会话消息超过一页时最新页长度不变，仅长度依赖会漏掉新消息
  const lastMessageId =
    detail && detail.messages.length > 0 ? detail.messages[detail.messages.length - 1].id : null;
  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    const preserve = preserveScrollRef.current;
    // 程序化滚动后的 scroll 事件不触发“阅读即已读”
    suppressScrollReadRef.current = true;
    if (scrollReadTimerRef.current) window.clearTimeout(scrollReadTimerRef.current);
    scrollReadTimerRef.current = window.setTimeout(() => {
      suppressScrollReadRef.current = false;
      scrollReadTimerRef.current = null;
    }, 350);
    if (preserve) {
      const previousHeight = node.scrollHeight - preserve.prevHeight;
      node.scrollTop = preserve.prevTop + previousHeight;
      preserveScrollRef.current = null;
      return;
    }
    const conversationId = detail?.conversation.id ?? null;
    const changed = lastConversationIdRef.current !== conversationId;
    lastConversationIdRef.current = conversationId;
    if (changed || messagesAtBottomRef.current) {
      setHasNewBelow(false);
      node.scrollTop = node.scrollHeight;
    } else {
      setHasNewBelow(true);
    }
  }, [detail?.conversation.id, detail?.messages.length, lastMessageId]);

  useEffect(() => {
    return () => {
      if (scrollReadTimerRef.current) window.clearTimeout(scrollReadTimerRef.current);
    };
  }, []);

  const loadEarlier = useCallback(async () => {
    const id = selectedIdRef.current;
    if (!id || loadingEarlier || !history.hasMore || !history.nextCursor) return;
    const node = messagesRef.current;
    if (node) {
      preserveScrollRef.current = { prevHeight: node.scrollHeight, prevTop: node.scrollTop };
    }
    setLoadingEarlier(true);
    await fetchDetail(id, { silent: true, before: history.nextCursor });
    setLoadingEarlier(false);
  }, [loadingEarlier, history, fetchDetail]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      if (id === selectedIdRef.current) {
        // 同会话再次点击：只补一次“已读”，不重置分页/滚动
        markCurrentReadOnce();
        return;
      }
      markReadOnNextFetchRef.current = true;
      selectedIdRef.current = id;
      setSelectedId(id);
      setConversationParam(id);
    },
    [markCurrentReadOnce, setConversationParam]
  );

  const leaveConversation = useCallback(() => {
    selectedIdRef.current = null;
    setSelectedId(null);
    setConversationParam(null);
  }, [setConversationParam]);

  const hasFilters = Boolean(search) || status !== "all" || unreadOnly;

  const statusOptions = useMemo(
    () =>
      STATUS_FILTERS.map((filter) => ({
        value: filter.value,
        label:
          filter.value === "HUMAN_REQUESTED" && counts.handoff > 0
            ? `${filter.label}（${counts.handoff}）`
            : filter.label,
      })),
    [counts.handoff]
  );

  const addProductCard = (item: AdminProductSearchItem) => {
    if (!item.image) {
      showError("该产品缺少图片，无法生成卡片");
      return;
    }
    if (selectedProducts.length >= 3) {
      showError("最多添加 3 个产品卡片");
      return;
    }
    if (selectedProducts.some((product) => product.id === item.id)) {
      setProductPickerOpen(false);
      return;
    }
    const image = item.image;
    setSelectedProducts((current) => [
      ...current,
      {
        id: item.id,
        name: item.name,
        category: item.category,
        price: item.price,
        image,
        ...(item.capacity ? { capacity: item.capacity } : {}),
        benefits: [],
      },
    ]);
    setProductPickerOpen(false);
  };

  const sendReply = async () => {
    if (!detail || sending) return;
    if (!detail.actions.canReply) {
      showError("人工专属护肤顾问为钻石卡权益，当前会话不可人工回复");
      return;
    }
    const attachmentId = pendingAttachment?.id ?? null;
    if (pendingAttachment && !attachmentId) {
      showError(pendingAttachment.error ? "图片上传失败，请重试或移除" : "图片仍在上传，请稍候");
      return;
    }
    const content = reply.trim();
    const productIds = selectedProducts.map((product) => product.id);
    if (!content && !attachmentId && productIds.length === 0) return;
    const conversationId = detail.conversation.id;

    const failed = failedSendRef.current;
    const reuseClientId =
      failed &&
      failed.conversationId === conversationId &&
      failed.content === content &&
      failed.attachmentId === attachmentId &&
      failed.productIds.join(",") === productIds.join(",");
    const clientMessageId = reuseClientId
      ? failed.clientMessageId
      : `c_admin_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    setSending(true);
    try {
      const payload: {
        content?: string;
        attachmentId?: string;
        productIds?: string[];
        clientMessageId: string;
      } = { clientMessageId };
      if (content) payload.content = content;
      if (attachmentId) payload.attachmentId = attachmentId;
      if (productIds.length > 0) payload.productIds = productIds;
      await apiPost(
        `/api/admin/customer-service/conversations/${conversationId}/messages`,
        payload
      );
      failedSendRef.current = null;
      delete draftsRef.current[conversationId];
      success(
        productIds.length > 0
          ? "产品卡片已发送"
          : attachmentId
            ? "已发送"
            : "已回复"
      );
      if (selectedIdRef.current === conversationId) {
        replyRef.current = "";
        setReply("");
        clearPendingAttachment();
        clearSelectedProducts();
        try {
          await fetchDetail(conversationId, { silent: true });
          // 发送后回到底部，避免用户此前上翻时新消息提示指向自己刚发出的消息
          scrollToBottom();
        } catch {
          setDetailStale(true);
          showError("消息已发送，但刷新失败，请稍后手动刷新");
        }
      }
      try {
        await fetchList({ silent: true });
      } catch {
        setListStale(true);
      }
      refreshNavCounts();
    } catch (error) {
      // POST 真正失败才保留草稿并复用 clientMessageId，避免网络超时后重复回复。
      failedSendRef.current = {
        conversationId,
        content,
        attachmentId,
        productIds,
        clientMessageId,
      };
      showError(error instanceof Error ? error.message : "回复失败");
    } finally {
      setSending(false);
    }
  };

  const runAction = async (action: "close" | "resume_ai") => {
    if (!detail || actionLoading) return;
    if (action === "close") {
      const confirmed = await confirmDialog({
        title: "结束会话",
        description: "结束后用户将收到会话结束提示；继续留言会重新开始 AI 会话。",
        confirmText: "结束会话",
        cancelText: "取消",
        type: "warning",
      });
      if (!confirmed) return;
    }
    const conversationId = detail.conversation.id;
    setActionLoading(action);
    try {
      await apiPatch(`/api/admin/customer-service/conversations/${conversationId}`, {
        action,
      });
      success(action === "close" ? "会话已结束" : "已恢复 AI 顾问");
      if (selectedIdRef.current === conversationId) {
        await fetchDetail(conversationId, { silent: true });
      }
      await fetchList({ silent: true });
      refreshNavCounts();
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败");
    } finally {
      setActionLoading(null);
    }
  };

  const loadProfile = async () => {
    if (!detail || profileLoading) return;
    const conversationId = detail.conversation.id;
    const seq = ++profileSeqRef.current;
    setProfileLoading(true);
    setProfileError("");
    try {
      const data = await apiGet<AdvisorProfilePayload>(
        `/api/admin/customer-service/conversations/${conversationId}/profile`
      );
      if (seq !== profileSeqRef.current || selectedIdRef.current !== conversationId) return;
      setProfile(data);
    } catch (error) {
      if (seq !== profileSeqRef.current || selectedIdRef.current !== conversationId) return;
      setProfileError(error instanceof Error ? error.message : "获取顾问画像失败");
    } finally {
      if (seq === profileSeqRef.current) setProfileLoading(false);
    }
  };

  const profileEntries = useMemo(
    () => Object.entries(profile?.profile ?? {}).sort(([a], [b]) => a.localeCompare(b, "zh-CN")),
    [profile]
  );

  return (
    <PageStack>
      <PageHeader
        title="客服工作台"
        description="处理小程序护肤顾问会话与人工转接。用户侧只保留一个顾问会话。"
        accessory={
          <Badge variant={counts.handoff > 0 ? "warning" : "secondary"}>
            待人工 {counts.handoff}
          </Badge>
        }
      />

      <div className="grid gap-4 xl:h-[calc(100dvh-14rem)] xl:min-h-[480px] xl:grid-cols-[360px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 space-y-2.5 border-b border-line p-3">
            <AdminSearchInput
              value={search}
              onCommit={(next) => updateParams({ search: next || null })}
              ariaLabel="搜索会话"
              placeholder="搜索昵称 / 手机号后 4-11 位 / 用户 ID"
            />
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select
                  aria-label="按会话状态筛选"
                  size="sm"
                  value={status}
                  onChange={(event) => updateParams({ status: event.target.value })}
                  options={statusOptions}
                  className="h-8"
                />
              </div>
              <Switch
                label={counts.unread > 0 ? `仅未读（${counts.unread}）` : "仅未读"}
                checked={unreadOnly}
                onChange={(checked) => updateParams({ unread: checked ? "1" : null })}
                className="shrink-0 items-center"
              />
            </div>
            {listStale && (
              <p className="text-xs text-status-warning-strong">数据更新失败，正在重试…</p>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto max-xl:max-h-[60vh] max-xl:min-h-[320px]">
            {listLoading ? (
              <div className="space-y-1 p-2">
                {Array.from({ length: 8 }).map((_, index) => (
                  <Skeleton key={index} className="h-16 rounded-control" />
                ))}
              </div>
            ) : listError ? (
              <div className="flex h-full min-h-[280px] items-center justify-center p-6">
                <Empty
                  title="会话列表加载失败"
                  description="请检查网络后重试。"
                  action={
                    <Button variant="outline" size="sm" onClick={() => void fetchList()}>
                      重新加载
                    </Button>
                  }
                />
              </div>
            ) : items.length === 0 ? (
              <div className="flex h-full min-h-[320px] items-center justify-center p-6">
                <Empty
                  title={hasFilters ? "没有匹配的会话" : "暂无会话"}
                  description={
                    hasFilters
                      ? "换一个关键词或筛选条件试试。"
                      : "用户从肌智派小程序发起顾问咨询后会出现在这里。"
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-line-subtle">
                {items.map((item) => {
                  const displayName = item.user.nickname || item.user.phone || "未命名用户";
                  const membership =
                    MEMBERSHIP_LABELS[item.user.membershipLevel] || item.user.membershipLevel;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectConversation(item.id)}
                      aria-current={selectedId === item.id ? "true" : undefined}
                      title={`${displayName} · ${membership} · ${item.user.phone}`}
                      className={cn(
                        "relative w-full px-3.5 py-2.5 text-left transition-colors before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:content-['']",
                        selectedId === item.id
                          ? "bg-surface-muted before:bg-brand-primary"
                          : "hover:bg-surface-hover"
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                          {displayName}
                        </span>
                        {currentAdminId && item.assignedAdminId === currentAdminId && (
                          <Badge variant="info" size="sm">
                            我接待
                          </Badge>
                        )}
                        {item.adminUnreadCount > 0 && (
                          <Badge variant="danger" size="sm">
                            {item.adminUnreadCount > 99 ? "99+" : item.adminUnreadCount}
                          </Badge>
                        )}
                        <span className="shrink-0 text-xs tabular-nums text-ink-muted">
                          {formatRelativeTime(item.lastMessageAt)}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5">
                        {statusBadge(item.status)}
                        <span
                          className="min-w-0 flex-1 truncate text-xs text-ink-muted"
                          title={item.lastMessage?.content}
                        >
                          {item.lastMessage
                            ? `${SENDER_LABELS[item.lastMessage.senderType] || item.lastMessage.senderType}：${item.lastMessage.content}`
                            : "暂无消息"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {total > 0 && (
            <div className="shrink-0 border-t border-line px-4 py-2">
              <Pagination
                page={page}
                pageSize={20}
                total={total}
                onChange={(next) => updateParams({ page: String(next) })}
              />
            </div>
          )}
        </PanelCard>

        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", !selectedId && "max-xl:hidden")}
        >
          {!selectedId ? (
            <div className="flex flex-1 items-center justify-center p-8 text-center">
              <Empty
                icon={<Headphones className="h-8 w-8" />}
                title="选择一个会话"
                description="从左侧列表选择用户会话，查看消息并进行人工回复。"
              />
            </div>
          ) : detailLoading && !detail ? (
            <div className="space-y-3 p-5">
              <Skeleton className="h-8 w-48" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : detailError && !detail ? (
            <div className="flex flex-1 items-center justify-center p-8">
              <Empty
                title="会话加载失败"
                description="请重试或刷新页面。"
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => selectedId && void fetchDetail(selectedId)}
                  >
                    重试
                  </Button>
                }
              />
            </div>
          ) : detail ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => leaveConversation()}
                    className="rounded-full p-1.5 text-ink-muted hover:bg-surface-hover xl:hidden"
                    aria-label="返回会话列表"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                    <UserRound className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h2 className="truncate text-base font-medium text-ink">
                        {detail.user.nickname || "未命名用户"}
                      </h2>
                      {statusBadge(detail.conversation.status)}
                      {detail.conversation.status === "HUMAN_REQUESTED" &&
                        detail.conversation.handoffRequestedAt && (
                          <Badge variant="warning" size="sm">
                            已请求转人工 ·{" "}
                            {formatRelativeTime(detail.conversation.handoffRequestedAt)}
                          </Badge>
                        )}
                      {detail.conversation.aiGenerating && (
                        <Badge variant="info" size="sm">
                          AI 生成中
                        </Badge>
                      )}
                      {detail.user.status !== "ACTIVE" && (
                        <Badge variant="danger" size="sm">
                          账号状态：{detail.user.status}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-muted">
                      <span>
                        {MEMBERSHIP_LABELS[detail.user.membershipLevel] ||
                          detail.user.membershipLevel}
                      </span>
                      <span className="text-ink-faint">·</span>
                      <span className="tabular-nums">{detail.user.phone}</span>
                      {detail.conversation.assignedAdminName && (
                        <>
                          <span className="text-ink-faint">·</span>
                          <span>接待人：{detail.conversation.assignedAdminName}</span>
                        </>
                      )}
                      {detail.conversation.latestReportId && canReadReport && (
                        <>
                          <span className="text-ink-faint">·</span>
                          <a
                            href={`/admin/subsites/advisor/reports/${encodeURIComponent(detail.conversation.latestReportId)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-brand-primary hover:underline"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            查看测肤报告
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {canReadUsers && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<UserRound className="h-4 w-4" />}
                      onClick={() => setUserDetailUserId(detail.user.id)}
                    >
                      用户资料
                    </Button>
                  )}
                  {(canReadProfile || detail.actions.canResumeAi || detail.actions.canClose) && (
                    <Dropdown
                      align="end"
                      trigger={
                        <span
                          className={cn(
                            "inline-flex h-11 min-w-11 items-center justify-center rounded-control text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink sm:h-8 sm:min-w-8",
                            (actionLoading !== null || profileLoading) &&
                              "pointer-events-none opacity-50"
                          )}
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">更多会话操作</span>
                        </span>
                      }
                      items={[
                        ...(canReadProfile
                          ? [
                              {
                                label: "查看顾问画像",
                                icon: <Lock className="h-4 w-4" aria-hidden="true" />,
                                disabled: profileLoading,
                                onClick: () => void loadProfile(),
                              },
                            ]
                          : []),
                        ...(canReadProfile &&
                        canWrite &&
                        (detail.actions.canResumeAi || detail.actions.canClose)
                          ? [{ divider: true }]
                          : []),
                        ...(canWrite && detail.actions.canResumeAi
                          ? [
                              {
                                label: "恢复 AI 顾问",
                                icon: <RefreshCw className="h-4 w-4" aria-hidden="true" />,
                                disabled: actionLoading !== null,
                                onClick: () => void runAction("resume_ai"),
                              },
                            ]
                          : []),
                        ...(canWrite && detail.actions.canClose
                          ? [
                              {
                                label: "结束会话",
                                icon: <XCircle className="h-4 w-4" aria-hidden="true" />,
                                danger: true,
                                disabled: actionLoading !== null,
                                onClick: () => void runAction("close"),
                              },
                            ]
                          : []),
                      ]}
                    />
                  )}
                </div>
              </div>

              {detailStale && (
                <div className="mx-4 mt-3 text-xs text-status-warning-strong">
                  实时更新失败，正在重试…
                </div>
              )}

              {profileError && (
                <div className="mx-4 mt-4">
                  <InlineError message={profileError} />
                </div>
              )}

              {profile && (
                <PanelCard
                  tone="muted"
                  padding="sm"
                  className="mx-4 mt-4"
                  title={
                    <span className="inline-flex items-center gap-2">
                      <Lock className="h-4 w-4 text-ink-muted" />
                      顾问画像
                    </span>
                  }
                  action={
                    <Button variant="ghost" size="sm" onClick={() => setProfile(null)}>
                      收起
                    </Button>
                  }
                >
                  {profileEntries.length === 0 ? (
                    <p className="text-xs text-ink-muted">暂无画像信息</p>
                  ) : (
                    <DescriptionList columns={2} density="compact">
                      {profileEntries.map(([key, value]) => (
                        <DescriptionItem key={key} label={key} valueClassName="whitespace-pre-wrap">
                          {value}
                        </DescriptionItem>
                      ))}
                    </DescriptionList>
                  )}
                  <p className="mt-3 text-xs text-ink-muted">
                    画像包含过敏、孕期、医美等敏感健康信息，本次查看已写入审计日志。
                  </p>
                </PanelCard>
              )}

              <div className="relative flex min-h-0 flex-1 flex-col max-xl:max-h-[55vh]">
                <div
                  ref={messagesRef}
                  className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
                  onScroll={handleMessagesScroll}
                  aria-live="polite"
                >
                  {history.hasMore && (
                    <div className="flex justify-center pb-2">
                      <Button
                        variant="outline"
                        size="sm"
                        loading={loadingEarlier}
                        disabled={loadingEarlier}
                        onClick={() => void loadEarlier()}
                      >
                        加载更早消息
                      </Button>
                    </div>
                  )}
                  {detail.messages.length === 0 ? (
                    <p className="py-8 text-center text-sm text-ink-muted">暂无消息</p>
                  ) : (
                    detail.messages.map((message, index) => {
                      const previous = index > 0 ? detail.messages[index - 1] : null;
                      const newDay =
                        !previous || dateKeyOf(previous.createdAt) !== dateKeyOf(message.createdAt);
                      const isAdmin = message.senderType === "ADMIN";
                      const isSystem = message.senderType === "SYSTEM";
                      const grouped =
                        !newDay &&
                        previous?.senderType === message.senderType &&
                        new Date(message.createdAt).getTime() -
                          new Date(previous.createdAt).getTime() <
                          5 * 60 * 1000;
                      const senderLabel = `${
                        SENDER_LABELS[message.senderType] || message.senderType
                      }${isAdmin && message.adminName ? `（${message.adminName}）` : ""}`;
                      return (
                        <Fragment key={message.id}>
                          {newDay && (
                            <div className="my-3 flex items-center gap-3">
                              <span className="h-px flex-1 bg-line-subtle" aria-hidden="true" />
                              <span className="shrink-0 text-xs text-ink-faint">
                                {formatDaySeparator(message.createdAt)}
                              </span>
                              <span className="h-px flex-1 bg-line-subtle" aria-hidden="true" />
                            </div>
                          )}
                          {isSystem ? (
                            <div className="my-2 flex justify-center">
                              <span className="rounded-full bg-surface-muted px-2.5 py-1 text-xs text-ink-muted">
                                {message.content}
                              </span>
                            </div>
                          ) : (
                            <div
                              className={cn(
                                "flex",
                                isAdmin ? "justify-end" : "justify-start",
                                newDay ? "mt-0" : grouped ? "mt-1" : "mt-3"
                              )}
                            >
                              <div
                                className={cn(
                                  "flex max-w-[85%] flex-col sm:max-w-[72%]",
                                  isAdmin ? "items-end" : "items-start"
                                )}
                              >
                                {!grouped && (
                                  <div
                                    className={cn(
                                      "mb-1 flex items-center gap-1.5 px-1 text-xs",
                                      isAdmin && "justify-end"
                                    )}
                                  >
                                    <span className="font-medium text-ink-secondary">
                                      {senderLabel}
                                    </span>
                                    <span
                                      className="tabular-nums text-ink-faint"
                                      title={formatDateTime(message.createdAt)}
                                    >
                                      {formatMessageTime(message.createdAt)}
                                    </span>
                                  </div>
                                )}
                                {message.attachments?.length ? (
                                  <>
                                    {message.attachments.map((attachment) => (
                                      <a
                                        key={attachment.id}
                                        href={attachment.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title={
                                          grouped ? formatDateTime(message.createdAt) : undefined
                                        }
                                        className="mb-2 block max-w-full overflow-hidden rounded-control bg-surface-muted shadow-hairline ring-1 ring-line-subtle"
                                      >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={attachment.url}
                                          alt={
                                            message.senderType === "ADMIN"
                                              ? "已发送的图片"
                                              : "客户发送的图片"
                                          }
                                          loading="lazy"
                                          decoding="async"
                                          onError={() => void renewAttachment(attachment.id)}
                                          className="max-h-64 w-auto max-w-full object-contain"
                                        />
                                      </a>
                                    ))}
                                    {message.content && message.content.trim() !== "[图片]" && (
                                      <div
                                        className={cn(
                                          "rounded-card px-3.5 py-2 text-sm",
                                          messageTone(message.senderType)
                                        )}
                                      >
                                        <p className="whitespace-pre-wrap break-words leading-relaxed">
                                          {message.content}
                                        </p>
                                      </div>
                                    )}
                                  </>
                                ) : (
                                  <div
                                    className={cn(
                                      "rounded-card px-3.5 py-2 text-sm",
                                      messageTone(message.senderType)
                                    )}
                                    title={grouped ? formatDateTime(message.createdAt) : undefined}
                                  >
                                    <p className="whitespace-pre-wrap break-words leading-relaxed">
                                      {message.content}
                                    </p>
                                  </div>
                                )}
                                {message.productCards?.items?.length ? (
                                  <div className="mt-2 w-full space-y-1.5">
                                    {message.productCards.items.map((product) => (
                                      <div
                                        key={product.id}
                                        className="flex items-center gap-2 rounded-control border border-line bg-surface px-2.5 py-2"
                                      >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={product.image}
                                          alt=""
                                          className="h-10 w-10 shrink-0 rounded-control object-cover"
                                        />
                                        <span className="min-w-0 flex-1">
                                          <span className="block truncate text-xs font-medium text-ink">
                                            {product.name}
                                          </span>
                                          <span className="block text-[11px] text-ink-muted">
                                            {product.category} · ¥{product.price}
                                          </span>
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </div>

                {hasNewBelow && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
                    <button
                      type="button"
                      onClick={scrollToBottom}
                      className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-brand-primary px-3 py-1.5 text-xs font-medium text-white shadow-popover transition-colors hover:bg-brand-primary/90 focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                      新消息
                    </button>
                  </div>
                )}
              </div>

              <div className="shrink-0 border-t border-line p-3 sm:p-4">
                {!canWrite ? (
                  <p className="text-xs text-ink-muted">当前账号没有客服会话回复权限。</p>
                ) : !detail.actions.canReply ? (
                  <p className="text-xs text-ink-muted">
                    当前会话不可人工回复：人工专属护肤顾问为钻石卡权益。
                  </p>
                ) : (
                  <PanelCard
                    padding="none"
                    className="overflow-hidden ring-line-strong transition-colors focus-within:ring-[length:var(--focus-ring-width,2px)] focus-within:ring-brand-primary/20"
                  >
                    {pendingAttachment && (
                      <div className="flex items-center gap-2.5 border-b border-line-subtle p-2.5">
                        <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-control border border-line bg-surface-muted">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={pendingAttachment.previewUrl}
                            alt="待发送图片"
                            className="h-full w-full object-cover"
                          />
                          {pendingAttachment.uploading && (
                            <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                              <Loader2
                                className="h-5 w-5 animate-spin text-white"
                                aria-hidden="true"
                              />
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1 text-xs">
                          {pendingAttachment.uploading ? (
                            <span className="text-ink-muted">图片上传中…</span>
                          ) : pendingAttachment.error ? (
                            <button
                              type="button"
                              onClick={retryPendingAttachment}
                              className="text-status-danger-fg hover:underline"
                            >
                              上传失败，点击重试
                            </button>
                          ) : (
                            <span className="text-ink-muted">图片已就绪，可附加文字后发送</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={clearPendingAttachment}
                          className="rounded-full p-1.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                          aria-label="移除图片"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {selectedProducts.length > 0 && (
                      <div className="flex flex-wrap gap-2 border-b border-line-subtle px-3 py-2.5">
                        {selectedProducts.map((product) => (
                          <span
                            key={product.id}
                            className="inline-flex max-w-full items-center gap-2 rounded-full bg-brand-primary/8 px-2.5 py-1 text-xs text-ink"
                          >
                            <span className="max-w-52 truncate">{product.name}</span>
                            <span className="tabular-nums text-ink-muted">¥{product.price}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedProducts((current) =>
                                  current.filter((item) => item.id !== product.id)
                                )
                              }
                              className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                              aria-label={`移除${product.name}`}
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <Textarea
                      aria-label="回复内容"
                      value={reply}
                      onChange={(event) => {
                        setReply(event.target.value);
                        replyRef.current = event.target.value;
                      }}
                      onFocus={markCurrentReadOnce}
                      onPaste={(event) => {
                        const file = event.clipboardData?.files?.[0];
                        if (file && file.type.startsWith("image/")) {
                          event.preventDefault();
                          void uploadAttachmentFile(file);
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.shiftKey) return;
                        if (event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        void sendReply();
                      }}
                      placeholder="输入给用户的回复，Enter 发送，Shift + Enter 换行"
                      maxLength={2000}
                      rows={2}
                      className="resize-none rounded-none border-0 bg-transparent px-3.5 pb-1.5 pt-2.5 focus:border-transparent focus:ring-0"
                    />
                    <div className="flex items-center justify-between gap-3 px-3 pb-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 shrink-0 px-0"
                          onClick={() => attachmentInputRef.current?.click()}
                          disabled={sending || Boolean(pendingAttachment?.uploading)}
                          aria-label="发送图片"
                          title="发送图片（JPG / PNG / WebP，≤5MB）"
                        >
                          <ImagePlus className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <input
                          ref={attachmentInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(event) => {
                            handleAttachmentInput(event.target.files);
                            event.target.value = "";
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 shrink-0 px-0"
                          onClick={() => setProductPickerOpen(true)}
                          disabled={sending || selectedProducts.length >= 3}
                          aria-label="添加产品卡片"
                          title="添加产品卡片（最多 3 个）"
                        >
                          <PackagePlus className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <span className="min-w-0 truncate text-xs text-ink-muted">
                          {pendingAttachment?.uploading
                            ? "图片上传中…"
                            : detail.conversation.status === "HUMAN_ACTIVE"
                              ? "Enter 发送 · Shift + Enter 换行"
                              : "发送后将转为人工接待"}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {reply.length > 0 && (
                          <span className="text-xs tabular-nums text-ink-muted">
                            {reply.length}/2000
                          </span>
                        )}
                        <Button
                          size="sm"
                          leftIcon={<Send className="h-4 w-4" />}
                          onClick={() => void sendReply()}
                          disabled={
                            (!reply.trim() &&
                              !pendingAttachment?.id &&
                              selectedProducts.length === 0) ||
                            sending ||
                            Boolean(pendingAttachment?.uploading) ||
                            Boolean(pendingAttachment?.error)
                          }
                          loading={sending}
                        >
                          发送
                        </Button>
                      </div>
                    </div>
                  </PanelCard>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center p-8">
              <Empty title="会话加载失败" description="请刷新后重试。" />
            </div>
          )}
        </PanelCard>
      </div>

      <UserDetailDrawer
        open={!!userDetailUserId}
        userId={userDetailUserId}
        onClose={() => setUserDetailUserId(null)}
        onChanged={() => {
          if (selectedIdRef.current) void fetchDetail(selectedIdRef.current, { silent: true });
          void fetchList({ silent: true });
        }}
        onDeleted={() => {
          setUserDetailUserId(null);
          if (selectedIdRef.current) void fetchDetail(selectedIdRef.current, { silent: true });
          void fetchList({ silent: true });
        }}
      />

      <Modal
        open={productPickerOpen}
        onClose={() => setProductPickerOpen(false)}
        title="添加产品卡片"
        description="最多选择 3 个已上架产品，发送后用户会收到可点击的产品卡。"
        size="md"
        footer={
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setProductPickerOpen(false)}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Input
            label="搜索产品"
            value={productSearch}
            onChange={(event) => setProductSearch(event.target.value)}
            placeholder="产品名称、英文名或 slug"
            autoFocus
          />
          {productError ? (
            <p className="text-sm text-status-danger-fg">{productError}</p>
          ) : productLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-hidden="true" />
            </div>
          ) : productResults.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">没有找到已上架产品</p>
          ) : (
            <div className="max-h-[55vh] space-y-1 overflow-y-auto pr-1">
              {productResults.map((item) => {
                const selected = selectedProducts.some((product) => product.id === item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => addProductCard(item)}
                    disabled={selected || selectedProducts.length >= 3}
                    className="flex w-full items-center gap-3 rounded-control border border-line px-3 py-2.5 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {item.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.image}
                        alt=""
                        className="h-12 w-12 shrink-0 rounded-control object-cover"
                      />
                    ) : (
                      <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control bg-surface-muted">
                        <Search className="h-4 w-4 text-ink-muted" aria-hidden="true" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {item.name}
                      </span>
                      <span className="mt-0.5 block text-xs text-ink-muted">
                        {item.category}
                        {item.capacity ? ` · ${item.capacity}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-ink">
                      ¥{item.price}
                    </span>
                    <span className="shrink-0 text-xs text-brand-primary">
                      {selected ? "已添加" : "添加"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Modal>
    </PageStack>
  );
}
