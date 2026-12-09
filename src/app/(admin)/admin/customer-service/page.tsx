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
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { apiGet, apiPatch, apiPost } from "@/lib/api-client";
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
    adminUnreadCount: number;
    userUnreadCount: number;
  };
  user: ConversationItem["user"];
  messages: ConversationMessage[];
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
  const { can } = useAdminPermissions();
  const { success, error: showError } = useToast();
  const canWrite = can("support:conversations:write");
  const canReadProfile = can("advisor:profile:read");
  const canReadReport = can("advisor:report:read");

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

  const [items, setItems] = useState<ConversationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ unread: 0, handoff: 0 });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const [profile, setProfile] = useState<AdvisorProfilePayload | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");
  const messagesRef = useRef<HTMLDivElement>(null);

  const refreshNavCounts = useCallback(() => {
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, []);

  const fetchList = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) setListLoading(true);
      try {
        const data = await apiGet<{
          items: ConversationItem[];
          pagination: { total: number };
          counts: { unread: number; handoff: number };
        }>("/api/admin/customer-service/conversations", {
          page,
          pageSize: 20,
          status: status === "all" ? undefined : status,
          unread: unreadOnly ? "unread" : undefined,
          search: search.trim() || undefined,
        });
        setItems(data.items);
        setTotal(data.pagination.total);
        setCounts(data.counts ?? { unread: 0, handoff: 0 });
        setListError(false);
        setSelectedId((current) => {
          if (current && data.items.some((item) => item.id === current)) return current;
          const isDesktop =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(min-width: 1280px)").matches;
          return isDesktop ? (data.items[0]?.id ?? null) : null;
        });
      } catch {
        if (!options.silent) {
          setListError(true);
          showError("获取客服会话失败");
        }
      } finally {
        if (!options.silent) setListLoading(false);
      }
    },
    [page, status, unreadOnly, search, showError]
  );

  const fetchDetail = useCallback(
    async (id: string, options: { silent?: boolean } = {}) => {
      if (!options.silent) setDetailLoading(true);
      try {
        const data = await apiGet<ConversationDetail>(
          `/api/admin/customer-service/conversations/${id}`
        );
        setDetail(data);
        setDetailError(false);
        refreshNavCounts();
      } catch {
        if (!options.silent) {
          setDetailError(true);
          showError("获取会话详情失败");
        }
      } finally {
        if (!options.silent) setDetailLoading(false);
      }
    },
    [refreshNavCounts, showError]
  );

  useEffect(() => {
    deferInEffect(fetchList);
  }, [fetchList]);

  useEffect(() => {
    deferInEffect(() => {
      setReply("");
      setDetail(null);
      setDetailError(false);
      if (!selectedId) {
        setProfile(null);
        return;
      }
      setProfile(null);
      setProfileError("");
      void fetchDetail(selectedId);
    });
  }, [selectedId, fetchDetail]);

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchList({ silent: true });
        void fetchDetail(selectedId, { silent: true });
      }
    }, 8000);
    return () => window.clearInterval(timer);
  }, [selectedId, fetchList, fetchDetail]);

  useEffect(() => {
    if (!detail) return;
    if (detail.conversation.adminUnreadCount === 0) return;
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, [detail]);

  useEffect(() => {
    const node = messagesRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [detail?.conversation.id, detail?.messages.length]);

  const hasFilters = Boolean(search) || status !== "all" || unreadOnly;

  const sendReply = async () => {
    if (!detail || !reply.trim() || sending) return;
    setSending(true);
    try {
      await apiPost(
        `/api/admin/customer-service/conversations/${detail.conversation.id}/messages`,
        {
          content: reply.trim(),
        }
      );
      setReply("");
      success("已回复");
      await fetchDetail(detail.conversation.id, { silent: true });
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
    setActionLoading(action);
    try {
      await apiPatch(`/api/admin/customer-service/conversations/${detail.conversation.id}`, {
        action,
      });
      success(action === "close" ? "会话已结束" : "已恢复 AI 顾问");
      await fetchDetail(detail.conversation.id, { silent: true });
      await fetchList({ silent: true });
    } catch (error) {
      showError(error instanceof Error ? error.message : "操作失败");
    } finally {
      setActionLoading(null);
    }
  };

  const loadProfile = async () => {
    if (!detail || profileLoading) return;
    setProfileLoading(true);
    setProfileError("");
    try {
      const data = await apiGet<AdvisorProfilePayload>(
        `/api/admin/customer-service/conversations/${detail.conversation.id}/profile`
      );
      setProfile(data);
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : "获取顾问画像失败");
    } finally {
      setProfileLoading(false);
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
        }
      />

      <div className="grid gap-4 xl:h-[calc(100dvh-15rem)] xl:min-h-[560px] xl:grid-cols-[360px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 space-y-3 border-b border-line p-4">
            <AdminSearchInput
              value={search}
              onCommit={(next) => updateParams({ search: next || null })}
              ariaLabel="搜索会话"
              placeholder="搜索昵称 / 手机号 / 用户 ID"
            />
            <div className="space-y-2">
              <SegmentedControl
                ariaLabel="按会话状态筛选"
                value={status}
                onChange={(next) => updateParams({ status: next })}
                options={STATUS_FILTERS}
                size="sm"
                className="w-full"
              />
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Switch
                    ariaLabel="仅显示未读会话"
                    checked={unreadOnly}
                    onChange={(checked) => updateParams({ unread: checked ? "1" : null })}
                  />
                  <span className="text-xs text-ink-muted">
                    仅未读
                    {counts.unread > 0 && (
                      <span className="ml-1 tabular-nums">{counts.unread}</span>
                    )}
                  </span>
                </div>
                {hasFilters && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => updateParams({ search: null, status: null, unread: null })}
                  >
                    清除筛选
                  </Button>
                )}
              </div>
            </div>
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
                    onClick={() => setSelectedId(item.id)}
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
                    onClick={() => setSelectedId(null)}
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
                            已请求转人工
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

              <div ref={messagesRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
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
                          <span>{SENDER_LABELS[message.senderType] || message.senderType}</span>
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
                      onChange={(event) => setReply(event.target.value)}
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
