"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  FileText,
  Headphones,
  Lock,
  RefreshCw,
  Send,
  UserRound,
  XCircle,
} from "lucide-react";
import {
  AdminSearchInput,
  DescriptionItem,
  DescriptionList,
  InlineError,
  PageStack,
  RequirePermission,
  SegmentedControl,
} from "@/components/admin";
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Pagination } from "@/components/ui/Pagination";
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

interface ConversationMessage {
  id: string;
  senderType: string;
  adminId: string | null;
  adminName?: string | null;
  content: string;
  metadata: Record<string, unknown> | null;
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
  if (senderType === "AI") return "bg-surface-subtle text-ink";
  return "bg-status-warning-soft text-status-warning-strong";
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
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const [profile, setProfile] = useState<AdvisorProfilePayload | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");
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

  const refreshNavCounts = useCallback(() => {
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, []);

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
        const next = keepsCurrent ?? (isDesktop ? (data.items[0]?.id ?? null) : null);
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
    async (
      id: string,
      options: { silent?: boolean; markRead?: boolean; before?: string } = {}
    ) => {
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
      const draft = selectedId ? draftsRef.current[selectedId] ?? "" : "";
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
  }, [selectedId, fetchDetail]);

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
    messagesAtBottomRef.current =
      node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    // 程序化滚动（自动贴底/加载更早定位）不算用户“阅读”动作
    if (!suppressScrollReadRef.current) markCurrentReadOnce();
  }, [markCurrentReadOnce]);

  // 新消息到达：仅在用户停留底部时跟随；加载更早消息时恢复原阅读位置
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
      node.scrollTop = node.scrollHeight;
    }
  }, [detail?.conversation.id, detail?.messages.length]);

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

  const sendReply = async () => {
    if (!detail || !reply.trim() || sending) return;
    const conversationId = detail.conversation.id;
    const content = reply.trim();
    setSending(true);
    try {
      await apiPost(
        `/api/admin/customer-service/conversations/${conversationId}/messages`,
        { content }
      );
      delete draftsRef.current[conversationId];
      success("已回复");
      if (selectedIdRef.current === conversationId) {
        replyRef.current = "";
        setReply("");
        await fetchDetail(conversationId, { silent: true });
      }
      await fetchList({ silent: true });
      refreshNavCounts();
    } catch (error) {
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
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel="按会话状态筛选"
              value={status}
              onChange={(next) => updateParams({ status: next })}
              options={STATUS_FILTERS}
              size="sm"
              className="max-sm:w-full"
            />
            <Switch
              label={counts.unread > 0 ? `仅未读（${counts.unread}）` : "仅未读"}
              checked={unreadOnly}
              onChange={(checked) => updateParams({ unread: checked ? "1" : null })}
              className="shrink-0 items-center"
            />
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={() => {
                void fetchList();
                if (selectedId) void fetchDetail(selectedId);
              }}
            >
              刷新
            </Button>
          </div>
        }
      />

      <div className="grid gap-4 xl:h-[calc(100dvh-20rem)] xl:min-h-[560px] xl:grid-cols-[360px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 border-b border-line p-4">
            <AdminSearchInput
              value={search}
              onCommit={(next) => updateParams({ search: next || null })}
              ariaLabel="搜索会话"
              placeholder="搜索昵称 / 手机号后 4-11 位 / 用户 ID"
            />
            {listStale && (
              <p className="mt-2 text-xs text-status-warning-strong">
                数据更新失败，正在重试…
              </p>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto max-xl:max-h-[60vh] max-xl:min-h-[320px]">
            {listLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} className="h-20 rounded-control" />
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
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectConversation(item.id)}
                    aria-current={selectedId === item.id ? "true" : undefined}
                    className={cn(
                      "w-full px-4 py-3 text-left transition-colors",
                      selectedId === item.id ? "bg-surface-muted" : "hover:bg-surface-hover"
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {item.user.nickname || item.user.phone || "未命名用户"}
                          </span>
                          {item.adminUnreadCount > 0 && (
                            <Badge variant="danger" size="sm">
                              {item.adminUnreadCount > 99 ? "99+" : item.adminUnreadCount}
                            </Badge>
                          )}
                          {currentAdminId && item.assignedAdminId === currentAdminId && (
                            <Badge variant="info" size="sm">
                              我接待
                            </Badge>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-xs text-ink-muted">
                          <span>
                            {MEMBERSHIP_LABELS[item.user.membershipLevel] ||
                              item.user.membershipLevel}
                          </span>
                          <span>·</span>
                          <span>{item.user.phone}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        {statusBadge(item.status)}
                        <div className="mt-1 text-xs text-ink-muted">
                          {formatRelativeTime(item.lastMessageAt)}
                        </div>
                      </div>
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-ink-muted">
                      {item.lastMessage
                        ? `${SENDER_LABELS[item.lastMessage.senderType] || item.lastMessage.senderType}：${item.lastMessage.content}`
                        : "暂无消息"}
                    </p>
                  </button>
                ))}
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
          className={cn(
            "flex min-h-0 flex-col overflow-hidden max-xl:min-h-[560px]",
            !selectedId && "max-xl:hidden"
          )}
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
              <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-line p-4">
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
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-medium text-ink">
                        {detail.user.nickname || "未命名用户"}
                      </h2>
                      {statusBadge(detail.conversation.status)}
                      {detail.conversation.status === "HUMAN_REQUESTED" &&
                        detail.conversation.handoffRequestedAt && (
                          <Badge variant="warning" size="sm">
                            已请求转人工 · {formatRelativeTime(detail.conversation.handoffRequestedAt)}
                          </Badge>
                        )}
                      {detail.conversation.aiGenerating && (
                        <Badge variant="info" size="sm">
                          AI 生成中
                        </Badge>
                      )}
                      {detail.conversation.userUnreadCount > 0 && (
                        <Badge variant="warning" size="sm">
                          用户未读 {detail.conversation.userUnreadCount}
                        </Badge>
                      )}
                      {detail.user.status !== "ACTIVE" && (
                        <Badge variant="danger" size="sm">
                          账号状态：{detail.user.status}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span>
                        {MEMBERSHIP_LABELS[detail.user.membershipLevel] ||
                          detail.user.membershipLevel}
                      </span>
                      <span>·</span>
                      <span>{detail.user.phone}</span>
                      {canReadUsers && (
                        <>
                          <span>·</span>
                          <a
                            href={`/admin/users?user=${encodeURIComponent(detail.user.id)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-brand-primary hover:underline"
                          >
                            <UserRound className="h-3.5 w-3.5" />
                            用户详情
                          </a>
                        </>
                      )}
                      {detail.conversation.assignedAdminName && (
                        <>
                          <span>·</span>
                          <span>接待人：{detail.conversation.assignedAdminName}</span>
                        </>
                      )}
                      {detail.conversation.latestReportId && canReadReport && (
                        <>
                          <span>·</span>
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
                <div className="flex flex-wrap items-center gap-2">
                  {canReadProfile && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<Lock className="h-4 w-4" />}
                      loading={profileLoading}
                      onClick={() => void loadProfile()}
                      disabled={profileLoading}
                    >
                      查看顾问画像
                    </Button>
                  )}
                  {canWrite && detail.actions.canResumeAi && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<RefreshCw className="h-4 w-4" />}
                      loading={actionLoading === "resume_ai"}
                      onClick={() => void runAction("resume_ai")}
                      disabled={actionLoading !== null}
                    >
                      恢复 AI
                    </Button>
                  )}
                  {canWrite && detail.actions.canClose && (
                    <Button
                      variant="outline"
                      size="sm"
                      leftIcon={<XCircle className="h-4 w-4" />}
                      loading={actionLoading === "close"}
                      onClick={() => void runAction("close")}
                      disabled={actionLoading !== null}
                    >
                      结束会话
                    </Button>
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

              <div ref={messagesRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4" onScroll={handleMessagesScroll} aria-live="polite">
                {history.hasMore && (
                  <div className="flex justify-center pb-1">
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
                  detail.messages.map((message) => (
                    <div
                      key={message.id}
                      className={cn(
                        "flex",
                        message.senderType === "ADMIN" ? "justify-end" : "justify-start"
                      )}
                    >
                      <div
                        className={cn(
                          "max-w-[85%] rounded-card px-3.5 py-2.5 text-sm",
                          messageTone(message.senderType)
                        )}
                      >
                        <div className="mb-1 flex items-center gap-2 text-xs opacity-70">
                          <span>
                            {SENDER_LABELS[message.senderType] || message.senderType}
                            {message.senderType === "ADMIN" && message.adminName
                              ? `（${message.adminName}）`
                              : ""}
                          </span>
                          <span>{formatDateTime(message.createdAt)}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words leading-relaxed">
                          {message.content}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="shrink-0 border-t border-line p-4">
                {!canWrite ? (
                  <p className="text-xs text-ink-muted">当前账号没有客服会话回复权限。</p>
                ) : (
                  <div className="space-y-2">
                    <Textarea
                      aria-label="回复内容"
                      value={reply}
                      onChange={(event) => {
                        setReply(event.target.value);
                        replyRef.current = event.target.value;
                      }}
                      onFocus={markCurrentReadOnce}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                          event.preventDefault();
                          void sendReply();
                        }
                      }}
                      placeholder="输入给用户的回复，支持换行，最多 2000 字"
                      maxLength={2000}
                      rows={3}
                      className="resize-y"
                    />
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs text-ink-muted">
                        {reply.length}/2000 · 回复后会话将转为人工接待
                      </span>
                      <Button
                        size="sm"
                        leftIcon={<Send className="h-4 w-4" />}
                        onClick={() => void sendReply()}
                        disabled={!reply.trim() || sending}
                        loading={sending}
                      >
                        发送回复
                      </Button>
                    </div>
                  </div>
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
    </PageStack>
  );
}
