"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRightLeft,
  BarChart3,
  CheckCheck,
  FileText,
  Headphones,
  ImagePlus,
  Loader2,
  Lock,
  MessageSquareText,
  LogOut,
  MoreHorizontal,
  PackagePlus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  StickyNote,
  Tags,
  UserCheck,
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
import { CustomerServiceKpiModal } from "@/components/admin/customer-service/CustomerServiceKpiModal";
import { UserDetailDrawer } from "@/components/admin/users/UserDetailDrawer";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dropdown } from "@/components/ui/Dropdown";
import { Empty } from "@/components/ui/Empty";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { useConfirmDialog } from "@/components/ui/ConfirmProvider";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";
import {
  ADMIN_SESSION_EXPIRED_EVENT,
  apiDelete,
  apiGet,
  ApiError,
  apiPatch,
  apiPost,
} from "@/lib/api-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type ConversationStatus = "AI_ACTIVE" | "HUMAN_REQUESTED" | "HUMAN_ACTIVE" | "CLOSED";

interface ConversationItem {
  id: string;
  status: ConversationStatus;
  adminUnreadCount: number;
  handoffRequestedAt: string | null;
  lastMessageAt: string;
  lastUserMessageAt: string | null;
  waitingSince: string | null;
  tags?: string[];
  latestReportId: string | null;
  assignedAdminId: string | null;
  assignedAdminName: string | null;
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
    expired?: boolean;
  }[];
  readByUserAt?: string | null;
  attachmentsExpired?: boolean;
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
    tags: string[];
    notesCount: number;
    lastClosedAt: string | null;
    lastClosedByAdminId: string | null;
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
  csat: {
    rating: number;
    comment: string | null;
    createdAt: string;
    supportAdminName: string | null;
  } | null;
  actions: {
    canReply: boolean;
    canClaim: boolean;
    canRelease: boolean;
    canTransfer: boolean;
    canClose: boolean;
    canResumeAi: boolean;
  };
}

interface SupportNoteItem {
  id: string;
  adminId: string | null;
  adminName: string | null;
  content: string;
  createdAt: string;
}

interface SupportQuickReplyItem {
  id: string;
  title: string;
  content: string;
  category: string | null;
  sortOrder: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SupportAgentItem {
  id: string;
  name: string;
  email: string;
  activeCount: number;
  limit: number;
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
  const { requireTotp, totpModal } = useTotpConfirm();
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
  const assignedParam = searchParams.get("assigned") ?? "all";
  const assigned = ["all", "me", "unassigned"].includes(assignedParam) ? assignedParam : "all";
  const sortParam = searchParams.get("sort") ?? "waiting";
  const sort = sortParam === "recent" ? "recent" : "waiting";
  const tag = searchParams.get("tag") ?? "";
  const search = searchParams.get("search") ?? "";

  const updateParams = useCallback(
    (updates: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (
          value === null ||
          value === "" ||
          (key === "status" && value === "all") ||
          (key === "assigned" && value === "all") ||
          (key === "sort" && value === "waiting")
        ) {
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
  const [counts, setCounts] = useState({ unread: 0, handoff: 0, activeUnread: 0 });
  const [capacity, setCapacity] = useState<{ active: number; limit: number } | null>(null);
  const [service, setService] = useState<{ open: boolean; label: string } | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listRefreshing, setListRefreshing] = useState(false);
  const [listError, setListError] = useState(false);
  const [listStale, setListStale] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [kpiOpen, setKpiOpen] = useState(false);
  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [tagSaving, setTagSaving] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState("");
  const [notes, setNotes] = useState<SupportNoteItem[]>([]);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [quickReplies, setQuickReplies] = useState<SupportQuickReplyItem[]>([]);
  const [quickRepliesLoading, setQuickRepliesLoading] = useState(false);
  const [quickReplyManagerOpen, setQuickReplyManagerOpen] = useState(false);
  const [quickReplyError, setQuickReplyError] = useState("");
  const [quickReplyEditingId, setQuickReplyEditingId] = useState<string | null>(null);
  const [quickReplyTitle, setQuickReplyTitle] = useState("");
  const [quickReplyContent, setQuickReplyContent] = useState("");
  const [quickReplyCategory, setQuickReplyCategory] = useState("");
  const [quickReplySaving, setQuickReplySaving] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agents, setAgents] = useState<SupportAgentItem[]>([]);
  const [agentsError, setAgentsError] = useState("");
  const [transferReason, setTransferReason] = useState("");
  const [transferTargetId, setTransferTargetId] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(
    () => searchParams.get("conversation") || null
  );
  // 首次通过 URL 深链打开的会话：即使不在当前筛选页内也应保持选中，直到用户主动切换
  const initialUrlConversationRef = useRef<string | null>(searchParams.get("conversation") || null);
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
  // 已输入文字、待发送附件或已选商品卡都算草稿：列表刷新/筛选变化时不得自动切走当前会话
  const composerDraftRef = useRef(false);
  useEffect(() => {
    composerDraftRef.current = Boolean(
      reply.trim() || pendingAttachment || selectedProducts.length > 0
    );
  }, [reply, pendingAttachment, selectedProducts]);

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
  const lastMarkedReadMessageIdRef = useRef<string | null>(null);
  const lastStreamSnapshotRef = useRef<string>("");
  const readInFlightRef = useRef(false);
  const detailRef = useRef<ConversationDetail | null>(null);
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
  const pendingAttachmentIdRef = useRef<string | null>(null);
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
    const remoteId = pendingAttachmentIdRef.current;
    pendingAttachmentIdRef.current = null;
    if (remoteId) {
      // 已上传但未发送的图片：通知服务端立即释放用户图片配额
      void apiDelete(
        `/api/admin/customer-service/attachments/${encodeURIComponent(remoteId)}`
      ).catch(() => undefined);
    }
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
                      attachment.id === attachmentId ? { ...attachment, url: data.url } : attachment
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

      // 替换待发送图片：先释放旧预览与旧附件
      attachmentUploadSeqRef.current += 1;
      const previousRemoteId = pendingAttachmentIdRef.current;
      pendingAttachmentIdRef.current = null;
      if (previousRemoteId) {
        void apiDelete(
          `/api/admin/customer-service/attachments/${encodeURIComponent(previousRemoteId)}`
        ).catch(() => undefined);
      }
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
        if (seq !== attachmentUploadSeqRef.current) {
          // 已切走会话或替换了图片：清掉本次迟到上传，避免占用用户配额
          void apiDelete(
            `/api/admin/customer-service/attachments/${encodeURIComponent(data.attachment.id)}`
          ).catch(() => undefined);
          return;
        }
        pendingAttachmentIdRef.current = data.attachment.id;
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
          counts: { unread: number; handoff: number; activeUnread: number };
          capacity?: { active: number; limit: number };
          service?: { open: boolean; label: string };
        }>("/api/admin/customer-service/conversations", {
          page,
          pageSize: 20,
          status: status === "all" ? undefined : status,
          unread: unreadOnly ? "unread" : undefined,
          assigned: assigned === "all" ? undefined : assigned,
          sort: sort === "waiting" ? undefined : sort,
          tag: tag || undefined,
          search: search.trim() || undefined,
        });
        if (seq !== listSeqRef.current) return;
        setItems(data.items);
        setTotal(data.pagination.total);
        setCounts(data.counts ?? { unread: 0, handoff: 0, activeUnread: 0 });
        if (data.capacity) setCapacity(data.capacity);
        if (data.service) setService(data.service);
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
        // 草稿/附件/链接深链选中的会话不因筛选或翻页变化自动带走，避免吞掉客服输入。
        // 不再在桌面端自动选中第一条会话：自动选中会触发 markRead 清空共享未读，
        // 必须由客服明确点击会话或深链进入后再标记已读。
        const keepForDraft = Boolean(
          current && (composerDraftRef.current || replyRef.current.trim())
        );
        const keepDeepLinked = Boolean(current && current === initialUrlConversationRef.current);
        const next = keepsCurrent ?? (keepForDraft || keepDeepLinked ? current : null);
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
    [
      page,
      status,
      unreadOnly,
      assigned,
      sort,
      tag,
      search,
      showError,
      updateParams,
      setConversationParam,
    ]
  );

  const markReadUpTo = useCallback(
    (conversationId: string, messageId: string | null, fromMessageId?: string | null) => {
      if (!canWrite) return;
      if (!messageId || readInFlightRef.current) return;
      const readKey = `${fromMessageId ?? ""}:${messageId}`;
      if (lastMarkedReadMessageIdRef.current === readKey) return;
      readInFlightRef.current = true;
      void apiPost(`/api/admin/customer-service/conversations/${conversationId}/read`, {
        upToMessageId: messageId,
        ...(fromMessageId ? { fromMessageId } : {}),
      })
        .then((result) => {
          lastMarkedReadMessageIdRef.current = readKey;
          const remaining = (result as { adminUnreadCount?: number } | null)?.adminUnreadCount;
          setDetail((prev) =>
            prev && prev.conversation.id === conversationId
              ? {
                  ...prev,
                  conversation: {
                    ...prev.conversation,
                    adminUnreadCount: typeof remaining === "number" ? remaining : 0,
                  },
                }
              : prev
          );
          refreshNavCounts();
        })
        .catch(() => {
          // 失败不视为已读，下一次滚动/轮询会重试
        })
        .finally(() => {
          readInFlightRef.current = false;
        });
    },
    [canWrite, refreshNavCounts]
  );

  const fetchDetail = useCallback(
    async (
      id: string,
      options: { silent?: boolean; before?: string; markReadOnOpen?: boolean } = {}
    ) => {
      const seq = ++detailSeqRef.current;
      if (!options.silent) setDetailLoading(true);
      try {
        const query = new URLSearchParams();
        if (options.before) query.set("before", options.before);
        if (options.before) query.set("limit", "50");
        const suffix = query.toString() ? `?${query.toString()}` : "";
        const data = await apiGet<ConversationDetail>(
          `/api/admin/customer-service/conversations/${id}${suffix}`
        );
        if (seq !== detailSeqRef.current || selectedIdRef.current !== id) return;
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
        const lastIncoming = data.messages[data.messages.length - 1];
        const firstLoaded = data.messages[0];
        if (
          lastIncoming &&
          data.actions.canReply &&
          data.conversation.adminUnreadCount > 0 &&
          (options.before ||
            !options.silent ||
            options.markReadOnOpen ||
            messagesAtBottomRef.current)
        ) {
          markReadUpTo(id, lastIncoming.id, firstLoaded?.id ?? null);
        }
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
    [markReadUpTo, showError, setConversationParam]
  );

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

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
      lastMarkedReadMessageIdRef.current = null;
      messagesAtBottomRef.current = true;
      setHasNewBelow(false);
      preserveScrollRef.current = null;
      profileSeqRef.current += 1;
      setProfileLoading(false);
      if (!selectedId) {
        setProfile(null);
        return;
      }
      setProfile(null);
      setProfileError("");
      void fetchDetail(selectedId);
    });
  }, [selectedId, fetchDetail, clearPendingAttachment, clearSelectedProducts]);

  // 列表低频轮询（15s）；详情高频轮询（8s）；仅页面可见时请求
  // SSE real-time updates with low-frequency polling fallback.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const query = selectedId ? `?conversationId=${encodeURIComponent(selectedId)}` : "";
    const source = new EventSource(`/api/admin/customer-service/stream${query}`);
    const handleUpdate = (event: MessageEvent<string>) => {
      setStreamConnected(true);
      try {
        const data = JSON.parse(event.data) as {
          counts?: { handoff: number; activeUnread: number; myActive: number };
          capacity?: { active: number; limit: number };
          conversation?: {
            id: string;
            status: ConversationStatus;
            stateVersion: number;
            adminUnreadCount: number;
            lastMessageAt: string;
            lastUserMessageAt: string | null;
            assignedAdminId: string | null;
            aiGeneratingAt: string | null;
            lastClosedAt: string | null;
          } | null;
        };
        if (data.counts) {
          setCounts((prev) => ({
            ...prev,
            handoff: data.counts?.handoff ?? prev.handoff,
            activeUnread: data.counts?.activeUnread ?? prev.activeUnread,
          }));
        }
        if (data.capacity) setCapacity(data.capacity);
        const fingerprint = JSON.stringify([
          data.counts,
          data.conversation?.stateVersion,
          data.conversation?.lastMessageAt,
          data.conversation?.lastUserMessageAt,
          data.conversation?.status,
          data.conversation?.adminUnreadCount,
          data.conversation?.assignedAdminId,
          data.conversation?.aiGeneratingAt,
          data.conversation?.lastClosedAt,
        ]);
        if (fingerprint === lastStreamSnapshotRef.current) return;
        lastStreamSnapshotRef.current = fingerprint;
        void fetchList({ silent: true });
        const activeId = selectedIdRef.current;
        if (activeId && data.conversation?.id === activeId) {
          void fetchDetail(activeId, { silent: true });
        }
      } catch {
        // ignore malformed events
      }
    };
    const handleError = () => setStreamConnected(false);
    const handleSessionExpired = () => {
      window.dispatchEvent(new Event(ADMIN_SESSION_EXPIRED_EVENT));
    };
    source.addEventListener("update", handleUpdate as EventListener);
    source.addEventListener("error", handleError);
    source.addEventListener("session-expired", handleSessionExpired);
    return () => {
      source.removeEventListener("update", handleUpdate as EventListener);
      source.removeEventListener("error", handleError);
      source.removeEventListener("session-expired", handleSessionExpired);
      source.close();
      setStreamConnected(false);
      lastStreamSnapshotRef.current = "";
    };
  }, [selectedId, fetchList, fetchDetail]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchList({ silent: true });
    }, 60000);
    return () => window.clearInterval(timer);
  }, [fetchList]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchDetail(selectedId, { silent: true });
      }
    }, 30000);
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
    if (!id) return;
    const messages = detailRef.current?.messages;
    const last = messages && messages.length > 0 ? messages[messages.length - 1] : null;
    const first = messages && messages.length > 0 ? messages[0] : null;
    if (last) markReadUpTo(id, last.id, first?.id ?? null);
  }, [markReadUpTo]);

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
      initialUrlConversationRef.current = null;
      selectedIdRef.current = id;
      setSelectedId(id);
      setConversationParam(id);
    },
    [markCurrentReadOnce, setConversationParam]
  );

  const leaveConversation = useCallback(() => {
    initialUrlConversationRef.current = null;
    selectedIdRef.current = null;
    setSelectedId(null);
    setConversationParam(null);
  }, [setConversationParam]);

  const hasFilters =
    Boolean(search) || status !== "all" || unreadOnly || assigned !== "all" || Boolean(tag);
  const popoverFilterCount =
    Number(status !== "all") +
    Number(unreadOnly) +
    Number(assigned !== "all") +
    Number(sort !== "waiting");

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
      const assignedToOther =
        detail.conversation.assignedAdminId &&
        detail.conversation.assignedAdminId !== currentAdminId;
      showError(
        assignedToOther
          ? "该会话由其他客服接待中，当前不可回复"
          : "当前会话不可人工回复（会员等级不支持或已由其他客服处理）"
      );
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
        readUpToMessageId?: string;
      } = { clientMessageId };
      if (content) payload.content = content;
      if (attachmentId) payload.attachmentId = attachmentId;
      if (productIds.length > 0) payload.productIds = productIds;
      const latestMessageId = detail.messages[detail.messages.length - 1]?.id;
      if (latestMessageId) payload.readUpToMessageId = latestMessageId;
      await apiPost(
        `/api/admin/customer-service/conversations/${conversationId}/messages`,
        payload
      );
      failedSendRef.current = null;
      delete draftsRef.current[conversationId];
      success(productIds.length > 0 ? "产品卡片已发送" : attachmentId ? "已发送" : "已回复");
      if (selectedIdRef.current === conversationId) {
        replyRef.current = "";
        setReply("");
        // 图片已随消息绑定为 ATTACHED，不能再走“丢弃未发送附件”接口
        pendingAttachmentIdRef.current = null;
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

  const manualRefresh = useCallback(async () => {
    if (listRefreshing) return;
    setListRefreshing(true);
    try {
      await fetchList({ silent: true });
      const id = selectedIdRef.current;
      if (id) await fetchDetail(id, { silent: true });
    } finally {
      setListRefreshing(false);
    }
  }, [fetchDetail, fetchList, listRefreshing]);

  const openTagEditor = () => {
    if (!detail) return;
    setTagDraft(detail.conversation.tags ?? []);
    setTagInput("");
    setTagEditorOpen(true);
  };

  const addTag = () => {
    const candidates = tagInput
      .split(/[?,]/)
      .map((value) => value.trim().replace(/^#+/, "").trim())
      .filter(Boolean);
    if (candidates.length === 0) return;
    setTagDraft((current) => {
      const next = [...current];
      for (const candidate of candidates) {
        if (!/^[\w\u4e00-\u9fff?-]{1,20}$/u.test(candidate)) continue;
        if (next.includes(candidate)) continue;
        if (next.length >= 10) break;
        next.push(candidate);
      }
      return next;
    });
    setTagInput("");
  };

  const saveTags = async () => {
    if (!detail || tagSaving) return;
    const conversationId = detail.conversation.id;
    setTagSaving(true);
    try {
      const data = await apiPatch<{ tags: string[] }>(
        `/api/admin/customer-service/conversations/${conversationId}/tags`,
        { tags: tagDraft }
      );
      setDetail((prev) =>
        prev && prev.conversation.id === conversationId
          ? { ...prev, conversation: { ...prev.conversation, tags: data.tags } }
          : prev
      );
      success("标签已保存");
      setTagEditorOpen(false);
      await fetchList({ silent: true });
    } catch (error) {
      showError(error instanceof Error ? error.message : "保存标签失败");
    } finally {
      setTagSaving(false);
    }
  };

  const openNotes = async () => {
    if (!detail) return;
    setNotesOpen(true);
    setNotesError("");
    setNotesLoading(true);
    try {
      const data = await apiGet<{ notes: SupportNoteItem[] }>(
        `/api/admin/customer-service/conversations/${detail.conversation.id}/notes`
      );
      setNotes(data.notes ?? []);
    } catch (error) {
      setNotes([]);
      setNotesError(error instanceof Error ? error.message : "获取内部备注失败");
    } finally {
      setNotesLoading(false);
    }
  };

  const submitNote = async () => {
    if (!detail || noteSaving) return;
    const content = noteDraft.trim();
    if (!content) return;
    const conversationId = detail.conversation.id;
    setNoteSaving(true);
    try {
      const data = await apiPost<{ note: SupportNoteItem }>(
        `/api/admin/customer-service/conversations/${conversationId}/notes`,
        { content }
      );
      setNotes((current) => [data.note, ...current]);
      setNoteDraft("");
      setDetail((prev) =>
        prev && prev.conversation.id === conversationId
          ? {
              ...prev,
              conversation: {
                ...prev.conversation,
                notesCount: prev.conversation.notesCount + 1,
              },
            }
          : prev
      );
      success("备注已添加");
    } catch (error) {
      showError(error instanceof Error ? error.message : "添加备注失败");
    } finally {
      setNoteSaving(false);
    }
  };

  const loadQuickReplies = useCallback(async () => {
    setQuickRepliesLoading(true);
    setQuickReplyError("");
    try {
      const data = await apiGet<{ replies: SupportQuickReplyItem[] }>(
        "/api/admin/customer-service/quick-replies"
      );
      setQuickReplies(data.replies ?? []);
    } catch (error) {
      setQuickReplies([]);
      setQuickReplyError(error instanceof Error ? error.message : "获取快捷回复失败");
    } finally {
      setQuickRepliesLoading(false);
    }
  }, []);

  useEffect(() => {
    deferInEffect(loadQuickReplies);
  }, [loadQuickReplies]);

  const resetQuickReplyForm = () => {
    setQuickReplyEditingId(null);
    setQuickReplyTitle("");
    setQuickReplyContent("");
    setQuickReplyCategory("");
  };

  const insertQuickReply = (content: string) => {
    const next = replyRef.current ? `${replyRef.current}\n${content}` : content;
    replyRef.current = next;
    setReply(next);
  };

  const startEditQuickReply = (item: SupportQuickReplyItem) => {
    setQuickReplyEditingId(item.id);
    setQuickReplyTitle(item.title);
    setQuickReplyContent(item.content);
    setQuickReplyCategory(item.category ?? "");
  };

  const saveQuickReply = async () => {
    if (quickReplySaving) return;
    const title = quickReplyTitle.trim();
    const content = quickReplyContent.trim();
    if (!title || !content) {
      showError("请填写快捷回复标题和内容");
      return;
    }
    setQuickReplySaving(true);
    try {
      if (quickReplyEditingId) {
        await apiPatch(`/api/admin/customer-service/quick-replies/${quickReplyEditingId}`, {
          title,
          content,
          category: quickReplyCategory.trim() || null,
        });
      } else {
        await apiPost("/api/admin/customer-service/quick-replies", {
          title,
          content,
          category: quickReplyCategory.trim() || null,
        });
      }
      success(quickReplyEditingId ? "快捷回复已更新" : "快捷回复已创建");
      resetQuickReplyForm();
      await loadQuickReplies();
    } catch (error) {
      showError(error instanceof Error ? error.message : "保存快捷回复失败");
    } finally {
      setQuickReplySaving(false);
    }
  };

  const toggleQuickReply = async (item: SupportQuickReplyItem) => {
    if (quickReplySaving) return;
    setQuickReplySaving(true);
    try {
      await apiPatch(`/api/admin/customer-service/quick-replies/${item.id}`, {
        enabled: !item.enabled,
      });
      success(item.enabled ? "快捷回复已停用" : "快捷回复已启用");
      await loadQuickReplies();
    } catch (error) {
      showError(error instanceof Error ? error.message : "更新快捷回复失败");
    } finally {
      setQuickReplySaving(false);
    }
  };

  const deleteQuickReply = async (item: SupportQuickReplyItem) => {
    const confirmed = await confirmDialog({
      title: "删除快捷回复",
      description: `确定删除“${item.title}”？`,
      confirmText: "删除",
      cancelText: "取消",
      type: "danger",
    });
    if (!confirmed) return;
    try {
      await apiDelete(`/api/admin/customer-service/quick-replies/${item.id}`);
      success("快捷回复已删除");
      if (quickReplyEditingId === item.id) resetQuickReplyForm();
      await loadQuickReplies();
    } catch (error) {
      showError(error instanceof Error ? error.message : "删除快捷回复失败");
    }
  };

  const loadAgents = useCallback(async () => {
    setAgentsLoading(true);
    setAgentsError("");
    try {
      const data = await apiGet<{ agents: SupportAgentItem[] }>(
        "/api/admin/customer-service/agents"
      );
      setAgents(data.agents ?? []);
    } catch (error) {
      setAgents([]);
      setAgentsError(error instanceof Error ? error.message : "获取客服列表失败");
    } finally {
      setAgentsLoading(false);
    }
  }, []);

  const openTransfer = () => {
    setAgentsOpen(true);
    setTransferTargetId(null);
    setTransferReason("");
    void loadAgents();
  };

  const submitTransfer = async () => {
    if (!detail || !transferTargetId || actionLoading) return;
    const conversationId = detail.conversation.id;
    setActionLoading("transfer");
    try {
      await apiPost(`/api/admin/customer-service/conversations/${conversationId}/transfer`, {
        targetAdminId: transferTargetId,
        reason: transferReason.trim() || undefined,
      });
      success("会话已转接");
      setAgentsOpen(false);
      if (selectedIdRef.current === conversationId) {
        await fetchDetail(conversationId, { silent: true });
      }
      await fetchList({ silent: true });
      refreshNavCounts();
    } catch (error) {
      showError(error instanceof Error ? error.message : "转接失败");
    } finally {
      setActionLoading(null);
    }
  };

  const runAction = async (action: "close" | "resume_ai" | "claim" | "release") => {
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
    if (action === "release") {
      const confirmed = await confirmDialog({
        title: "释放会话",
        description: "释放后会话回到待人工队列，用户会收到“正在转接其他顾问”的提示。",
        confirmText: "释放",
        cancelText: "取消",
        type: "warning",
      });
      if (!confirmed) return;
    }
    const conversationId = detail.conversation.id;
    setActionLoading(action);
    try {
      if (action === "claim" || action === "release") {
        await apiPost(`/api/admin/customer-service/conversations/${conversationId}/${action}`);
      } else {
        await apiPatch(`/api/admin/customer-service/conversations/${conversationId}`, {
          action,
        });
      }
      success(
        action === "close"
          ? "会话已结束"
          : action === "resume_ai"
            ? "已恢复 AI 顾问"
            : action === "claim"
              ? "已接管会话"
              : "会话已释放到待人工队列"
      );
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
      const url = `/api/admin/customer-service/conversations/${conversationId}/profile`;
      let data: AdvisorProfilePayload;
      try {
        data = await apiGet<AdvisorProfilePayload>(url);
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        data = await apiGet<AdvisorProfilePayload>(url);
      }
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
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge variant={counts.handoff > 0 ? "warning" : "secondary"}>
              待人工 {counts.handoff}
            </Badge>
            <Badge variant={counts.activeUnread > 0 ? "danger" : "secondary"}>
              已接待未读 {counts.activeUnread}
            </Badge>
            {capacity && (
              <Badge variant={capacity.active >= capacity.limit ? "warning" : "info"}>
                我的并发 {capacity.active}/{capacity.limit}
              </Badge>
            )}
            {service && (
              <Badge variant={service.open ? "success" : "secondary"}>
                {service.open ? "服务中" : "非服务时段"} · {service.label}
              </Badge>
            )}
            <Badge variant={streamConnected ? "success" : "secondary"}>
              {streamConnected ? "实时" : "轮询"}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<BarChart3 className="h-4 w-4" />}
              onClick={() => setKpiOpen(true)}
            >
              数据看板
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={listRefreshing}
              onClick={() => void manualRefresh()}
            >
              刷新
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 xl:h-[calc(100dvh-14rem)] xl:min-h-[480px] xl:grid-cols-[360px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 space-y-2.5 border-b border-line p-3">
            <div className="flex items-center gap-2">
              <AdminSearchInput
                value={search}
                onCommit={(next) => updateParams({ search: next || null })}
                ariaLabel="搜索会话"
                placeholder="搜索昵称 / 手机号后 4-11 位 / 用户 ID / 消息内容"
                className="min-w-0 flex-1"
              />
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant={popoverFilterCount > 0 ? "secondary" : "outline"}
                    size="sm"
                    leftIcon={<SlidersHorizontal className="h-4 w-4" />}
                    aria-label="打开筛选和排序"
                    className="shrink-0"
                  >
                    筛选
                    {popoverFilterCount > 0 && (
                      <span className="rounded-full bg-brand-primary/10 px-1.5 text-xs tabular-nums text-brand-primary">
                        {popoverFilterCount}
                      </span>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 space-y-3 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink">筛选与排序</p>
                    {popoverFilterCount > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() =>
                          updateParams({
                            status: null,
                            assigned: null,
                            sort: null,
                            unread: null,
                          })
                        }
                      >
                        重置
                      </Button>
                    )}
                  </div>
                  <Select
                    label="会话状态"
                    size="sm"
                    value={status}
                    onChange={(event) => updateParams({ status: event.target.value })}
                    options={statusOptions}
                    className="h-8"
                  />
                  <Select
                    label="接待归属"
                    size="sm"
                    value={assigned}
                    onChange={(event) => updateParams({ assigned: event.target.value })}
                    options={[
                      { value: "all", label: "全部归属" },
                      { value: "me", label: "我的接待" },
                      { value: "unassigned", label: "未接待" },
                    ]}
                    className="h-8"
                  />
                  <Select
                    label="排序方式"
                    size="sm"
                    value={sort}
                    onChange={(event) => updateParams({ sort: event.target.value })}
                    options={[
                      { value: "waiting", label: "等待最久优先" },
                      { value: "recent", label: "最近活跃优先" },
                    ]}
                    className="h-8"
                  />
                  <div className="border-t border-line pt-3">
                    <Switch
                      label={counts.unread > 0 ? `仅未读（${counts.unread}）` : "仅未读"}
                      checked={unreadOnly}
                      onChange={(checked) => updateParams({ unread: checked ? "1" : null })}
                      className="items-center"
                    />
                  </div>
                </PopoverContent>
              </Popover>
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
                        {item.assignedAdminName && item.assignedAdminId !== currentAdminId && (
                          <Badge variant="secondary" size="sm">
                            {item.assignedAdminName}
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
                        {(item.tags ?? []).slice(0, 3).map((itemTag) => (
                          <button
                            key={itemTag}
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              updateParams({ tag: itemTag });
                            }}
                            className="shrink-0"
                          >
                            <Badge
                              variant="primary"
                              size="sm"
                              className="hover:bg-brand-primary/15"
                            >
                              #{itemTag}
                            </Badge>
                          </button>
                        ))}
                        {item.waitingSince &&
                          (item.status === "HUMAN_REQUESTED" || item.adminUnreadCount > 0) && (
                            <span className="shrink-0 text-xs text-status-warning-strong">
                              等待 {formatRelativeTime(item.waitingSince)}
                            </span>
                          )}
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
                            href={`/admin/subsites/advisor/reports/${encodeURIComponent(
                              detail.conversation.latestReportId
                            )}?userId=${encodeURIComponent(detail.user.id)}`}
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
                  {canWrite && detail.actions.canClaim && (
                    <Button
                      size="sm"
                      leftIcon={<UserCheck className="h-4 w-4" />}
                      loading={actionLoading === "claim"}
                      onClick={() => void runAction("claim")}
                    >
                      接管会话
                    </Button>
                  )}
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
                  {selectedId && (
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
                        (detail.actions.canClaim ||
                          detail.actions.canRelease ||
                          detail.actions.canTransfer ||
                          detail.actions.canResumeAi ||
                          detail.actions.canClose)
                          ? [{ divider: true }]
                          : []),
                        ...(Boolean(detail)
                          ? [
                              {
                                label: `内部备注${detail.conversation.notesCount > 0 ? `（${detail.conversation.notesCount}）` : ""}`,
                                icon: <StickyNote className="h-4 w-4" aria-hidden="true" />,
                                disabled: actionLoading !== null,
                                onClick: () => void openNotes(),
                              },
                            ]
                          : []),
                        ...(canWrite
                          ? [
                              {
                                label: "编辑标签",
                                icon: <Tags className="h-4 w-4" aria-hidden="true" />,
                                disabled: actionLoading !== null,
                                onClick: openTagEditor,
                              },
                            ]
                          : []),
                        ...(canWrite && detail.actions.canRelease
                          ? [
                              {
                                label: "释放会话",
                                icon: <LogOut className="h-4 w-4" aria-hidden="true" />,
                                disabled: actionLoading !== null,
                                onClick: () => void runAction("release"),
                              },
                            ]
                          : []),
                        ...(canWrite && detail.actions.canTransfer
                          ? [
                              {
                                label: "转接给其他客服",
                                icon: <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />,
                                disabled: actionLoading !== null,
                                onClick: openTransfer,
                              },
                            ]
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

              {detail.csat && (
                <div className="mx-4 mt-3 rounded-control border border-line bg-surface-subtle px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-muted">
                    <span className="font-medium text-ink">用户评价：{detail.csat.rating}/5</span>
                    {detail.csat.supportAdminName && (
                      <span>客服：{detail.csat.supportAdminName}</span>
                    )}
                    <span title={formatDateTime(detail.csat.createdAt)}>
                      {formatRelativeTime(detail.csat.createdAt)}
                    </span>
                  </div>
                  {detail.csat.comment && (
                    <p className="mt-1 whitespace-pre-wrap break-words text-ink-secondary">
                      {detail.csat.comment}
                    </p>
                  )}
                </div>
              )}

              {profile && (
                <PanelCard
                  padding="sm"
                  className="mx-4 mt-4"
                  title={
                    <span className="inline-flex items-center gap-2">
                      <Lock className="h-4 w-4 text-ink-muted" />
                      顾问画像
                      <Badge variant="warning" size="sm">
                        敏感
                      </Badge>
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
                                    {isAdmin && (
                                      <span
                                        className={cn(
                                          "inline-flex items-center gap-0.5 text-xs",
                                          message.readByUserAt
                                            ? "text-status-success-strong"
                                            : "text-ink-faint"
                                        )}
                                        title={
                                          message.readByUserAt
                                            ? `用户已读：${formatDateTime(message.readByUserAt)}`
                                            : "用户尚未查看"
                                        }
                                      >
                                        <CheckCheck className="h-3 w-3" aria-hidden="true" />
                                        {message.readByUserAt ? "已读" : "未读"}
                                      </span>
                                    )}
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
                                      {message.attachmentsExpired &&
                                      (!message.content || message.content === "[图片]")
                                        ? "图片已按隐私政策清理"
                                        : message.content}
                                    </p>
                                    {message.attachmentsExpired &&
                                      message.content &&
                                      message.content !== "[图片]" && (
                                        <p className="mt-1 text-xs opacity-70">
                                          图片已按隐私政策清理
                                        </p>
                                      )}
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
                                          <span className="block text-xs text-ink-muted">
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
                    {detail.conversation.assignedAdminId &&
                    detail.conversation.assignedAdminId !== currentAdminId
                      ? "该会话由其他客服接待中，当前账号不可回复。如需协作请先转接。"
                      : "当前会话不可人工回复（会员等级不支持人工服务或已由其他客服处理）。"}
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
                            className="bg-brand-primary/8 inline-flex max-w-full items-center gap-2 rounded-full px-2.5 py-1 text-xs text-ink"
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
                        <Dropdown
                          align="start"
                          trigger={
                            <span
                              className={cn(
                                "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink",
                                sending && "pointer-events-none opacity-50"
                              )}
                              aria-label="快捷回复"
                              title="快捷回复"
                            >
                              <MessageSquareText className="h-4 w-4" aria-hidden="true" />
                            </span>
                          }
                          items={[
                            ...quickReplies
                              .filter((item) => item.enabled)
                              .map((item) => ({
                                label: item.title,
                                onClick: () => insertQuickReply(item.content),
                              })),
                            ...(quickRepliesLoading
                              ? [{ label: "加载中…", disabled: true }]
                              : quickReplies.length === 0
                                ? [{ label: "暂无快捷回复", disabled: true }]
                                : []),
                            { divider: true },
                            {
                              label: "管理快捷回复",
                              onClick: () => {
                                resetQuickReplyForm();
                                setQuickReplyManagerOpen(true);
                                void loadQuickReplies();
                              },
                            },
                          ]}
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

      <CustomerServiceKpiModal open={kpiOpen} onClose={() => setKpiOpen(false)} />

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
                    <span className="shrink-0 text-sm tabular-nums text-ink">¥{item.price}</span>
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

      <Modal
        open={quickReplyManagerOpen}
        onClose={() => {
          if (!quickReplySaving) setQuickReplyManagerOpen(false);
        }}
        title="管理快捷回复"
        description="客服在输入框一键插入；内容不会自动发送。"
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button
              variant="ghost"
              onClick={() => setQuickReplyManagerOpen(false)}
              disabled={quickReplySaving}
            >
              关闭
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="space-y-2 rounded-control border border-line bg-surface-subtle p-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                label="标题"
                value={quickReplyTitle}
                onChange={(event) => setQuickReplyTitle(event.target.value)}
                maxLength={40}
                placeholder="例如：售后引导"
              />
              <Input
                label="分类（可选）"
                value={quickReplyCategory}
                onChange={(event) => setQuickReplyCategory(event.target.value)}
                maxLength={20}
                placeholder="例如：售后"
              />
            </div>
            <Textarea
              label="内容"
              value={quickReplyContent}
              onChange={(event) => setQuickReplyContent(event.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="输入要插入到回复框的内容"
            />
            <div className="flex justify-end gap-2">
              {quickReplyEditingId && (
                <Button variant="ghost" onClick={resetQuickReplyForm} disabled={quickReplySaving}>
                  取消编辑
                </Button>
              )}
              <Button
                onClick={() => void saveQuickReply()}
                loading={quickReplySaving}
                disabled={!quickReplyTitle.trim() || !quickReplyContent.trim()}
              >
                {quickReplyEditingId ? "保存修改" : "新增快捷回复"}
              </Button>
            </div>
          </div>
          {quickReplyError ? (
            <InlineError message={quickReplyError} />
          ) : quickRepliesLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-hidden="true" />
            </div>
          ) : quickReplies.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">暂无快捷回复</p>
          ) : (
            <div className="max-h-[40vh] space-y-2 overflow-y-auto pr-1">
              {quickReplies.map((item) => (
                <div key={item.id} className="rounded-control border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{item.title}</span>
                        {item.category && (
                          <Badge variant="secondary" size="sm">
                            {item.category}
                          </Badge>
                        )}
                        {!item.enabled && (
                          <Badge variant="warning" size="sm">
                            已停用
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-xs text-ink-muted">
                        {item.content}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button size="sm" variant="ghost" onClick={() => startEditQuickReply(item)}>
                        编辑
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={quickReplySaving}
                        onClick={() => void toggleQuickReply(item)}
                      >
                        {item.enabled ? "停用" : "启用"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-status-danger-fg"
                        onClick={() => void deleteQuickReply(item)}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={notesOpen}
        onClose={() => {
          if (!noteSaving) setNotesOpen(false);
        }}
        title="内部备注"
        description="仅管理端可见，用于客服交接与内部协作。"
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button variant="ghost" onClick={() => setNotesOpen(false)} disabled={noteSaving}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {canWrite && (
            <div className="space-y-2">
              <Textarea
                label="新增备注"
                value={noteDraft}
                onChange={(event) => setNoteDraft(event.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="例如：用户已提供订单号，等待售后确认"
              />
              <div className="flex items-center justify-between">
                <span className="text-xs text-ink-muted">{noteDraft.length}/2000</span>
                <Button
                  size="sm"
                  onClick={() => void submitNote()}
                  loading={noteSaving}
                  disabled={!noteDraft.trim()}
                >
                  添加备注
                </Button>
              </div>
            </div>
          )}
          {notesError ? (
            <InlineError message={notesError} />
          ) : notesLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-hidden="true" />
            </div>
          ) : notes.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">暂无内部备注</p>
          ) : (
            <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
              {notes.map((note) => (
                <div
                  key={note.id}
                  className="rounded-control border border-line bg-surface-subtle p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span>{note.adminName || "客服"}</span>
                    <span title={formatDateTime(note.createdAt)}>
                      {formatRelativeTime(note.createdAt)}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink">
                    {note.content}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={tagEditorOpen}
        onClose={() => {
          if (!tagSaving) setTagEditorOpen(false);
        }}
        title="编辑会话标签"
        description="最多 10 个标签，用于工作台筛选和统计；标签不会展示给用户。"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setTagEditorOpen(false)} disabled={tagSaving}>
              取消
            </Button>
            <Button onClick={() => void saveTags()} loading={tagSaving}>
              保存标签
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {tagDraft.length === 0 ? (
              <span className="text-sm text-ink-muted">暂无标签</span>
            ) : (
              tagDraft.map((itemTag) => (
                <span
                  key={itemTag}
                  className="bg-brand-primary/8 inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-ink"
                >
                  #{itemTag}
                  <button
                    type="button"
                    className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                    aria-label={`移除标签 ${itemTag}`}
                    onClick={() =>
                      setTagDraft((current) => current.filter((value) => value !== itemTag))
                    }
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))
            )}
          </div>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label="添加标签"
                value={tagInput}
                maxLength={20}
                placeholder="输入后按 Enter，或用逗号分隔多个标签"
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "，" || event.key === ",") {
                    event.preventDefault();
                    addTag();
                  }
                }}
              />
            </div>
            <Button variant="outline" onClick={addTag} disabled={!tagInput.trim()}>
              添加
            </Button>
          </div>
          <p className="text-xs text-ink-muted">
            支持中文、字母、数字、下划线和短横线，单个最多 20 字。
          </p>
        </div>
      </Modal>

      <Modal
        open={agentsOpen}
        onClose={() => {
          if (actionLoading === "transfer") return;
          setAgentsOpen(false);
        }}
        title="转接会话"
        description="转接后目标客服接管会话；用户会收到系统提示。"
        size="md"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => setAgentsOpen(false)}
              disabled={actionLoading === "transfer"}
            >
              取消
            </Button>
            <Button
              onClick={() => void submitTransfer()}
              loading={actionLoading === "transfer"}
              disabled={!transferTargetId}
            >
              确认转接
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {agentsError ? (
            <InlineError message={agentsError} />
          ) : (
            <Select
              label="转接给"
              value={transferTargetId ?? ""}
              onChange={(event) => setTransferTargetId(event.target.value || null)}
              options={agents
                .filter((agent) => agent.id !== currentAdminId)
                .map((agent) => ({
                  value: agent.id,
                  label: `${agent.name}（接待 ${agent.activeCount}/${agent.limit}）`,
                  disabled: agent.activeCount >= agent.limit,
                }))}
              placeholder={agentsLoading ? "加载中…" : "选择客服"}
              disabled={agentsLoading}
            />
          )}
          <Textarea
            label="转接说明（可选）"
            value={transferReason}
            onChange={(event) => setTransferReason(event.target.value)}
            maxLength={200}
            rows={2}
            placeholder="例如：需要售后/退款权限协助"
          />
        </div>
      </Modal>
      {totpModal}
    </PageStack>
  );
}
