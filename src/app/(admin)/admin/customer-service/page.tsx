"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Skeleton } from "@/components/ui/Skeleton";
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
  ADVANCED: "金卡会员",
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
  const { can } = useAdminPermissions();
  const { success, error: showError } = useToast();
  const canWrite = can("support:conversations:write");
  const canReadProfile = can("advisor:profile:read");
  const canReadReport = can("advisor:report:read");

  const [items, setItems] = useState<ConversationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ unread: 0, handoff: 0 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [listLoading, setListLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const [profile, setProfile] = useState<AdvisorProfilePayload | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");

  const refreshNavCounts = useCallback(() => {
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, []);

  const fetchList = useCallback(async (options: { silent?: boolean } = {}) => {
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
      setSelectedId((current) => {
        if (current && data.items.some((item) => item.id === current)) return current;
        return data.items[0]?.id ?? null;
      });
    } catch {
      if (!options.silent) showError("获取客服会话失败");
    } finally {
      if (!options.silent) setListLoading(false);
    }
  }, [page, status, unreadOnly, search, showError]);

  const fetchDetail = useCallback(async (id: string, options: { silent?: boolean } = {}) => {
    if (!options.silent) setDetailLoading(true);
    try {
      const data = await apiGet<ConversationDetail>(
        `/api/admin/customer-service/conversations/${id}`
      );
      setDetail(data);
      refreshNavCounts();
    } catch {
      if (!options.silent) showError("获取会话详情失败");
    } finally {
      if (!options.silent) setDetailLoading(false);
    }
  }, [refreshNavCounts, showError]);

  useEffect(() => {
    deferInEffect(fetchList);
  }, [fetchList]);

  useEffect(() => {
    deferInEffect(() => {
      setReply("");
      if (!selectedId) {
        setDetail(null);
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

  const totalPages = Math.max(1, Math.ceil(total / 20));

  const sendReply = async () => {
    if (!detail || !reply.trim() || sending) return;
    setSending(true);
    try {
      await apiPost(`/api/admin/customer-service/conversations/${detail.conversation.id}/messages`, {
        content: reply.trim(),
      });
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
    <div className="space-y-5">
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
            onClick={() => {
              void fetchList();
              if (selectedId) void fetchDetail(selectedId);
            }}
          >
            <RefreshCw className="h-4 w-4" />
            刷新
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
        <PanelCard padding="none" className="overflow-hidden">
          <div className="space-y-3 border-b border-line p-4">
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-control border border-line bg-surface px-3">
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      setPage(1);
                      void fetchList();
                    }
                  }}
                  placeholder="搜索昵称 / 手机号 / 用户 ID"
                  className="h-9 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setPage(1);
                  void fetchList();
                }}
              >
                搜索
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {STATUS_FILTERS.map((filter) => (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => {
                    setStatus(filter.value);
                    setPage(1);
                  }}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs transition-colors",
                    status === filter.value
                      ? "border-brand-primary bg-brand-primary/10 text-brand-primary"
                      : "border-line text-ink-muted hover:border-line-strong hover:text-ink"
                  )}
                >
                  {filter.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setUnreadOnly((value) => !value);
                  setPage(1);
                }}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs transition-colors",
                  unreadOnly
                    ? "border-status-warning-line bg-status-warning-soft text-status-warning-strong"
                    : "border-line text-ink-muted hover:border-line-strong hover:text-ink"
                )}
              >
                仅未读 {counts.unread > 0 ? counts.unread : ""}
              </button>
            </div>
          </div>

          <div className="max-h-[calc(100vh-280px)] min-h-[320px] overflow-y-auto">
            {listLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} className="h-20 rounded-control" />
                ))}
              </div>
            ) : items.length === 0 ? (
              <div className="p-8">
                <Empty title="暂无会话" description="用户从肌智派小程序发起顾问咨询后会出现在这里。" />
              </div>
            ) : (
              <div className="divide-y divide-line-subtle">
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={cn(
                      "w-full px-4 py-3 text-left transition-colors",
                      selectedId === item.id ? "bg-brand-primary/[0.06]" : "hover:bg-surface-hover"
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
                          <span>{MEMBERSHIP_LABELS[item.user.membershipLevel] || item.user.membershipLevel}</span>
                          <span>·</span>
                          <span>{item.user.phone}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        {statusBadge(item.status)}
                        <div className="mt-1 text-[11px] text-ink-faint">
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

          <div className="flex items-center justify-between border-t border-line px-4 py-3 text-xs text-ink-muted">
            <span>共 {total} 个会话</span>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                上一页
              </Button>
              <span>
                {page} / {totalPages}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
              >
                下一页
              </Button>
            </div>
          </div>
        </PanelCard>

        <PanelCard padding="none" className="min-h-[560px] overflow-hidden">
          {!selectedId ? (
            <div className="flex h-full min-h-[560px] items-center justify-center p-8 text-center">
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
          ) : detail ? (
            <div className="flex min-h-[560px] flex-col">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-4">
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
                      <h2 className="truncate text-base font-semibold text-ink">
                        {detail.user.nickname || "未命名用户"}
                      </h2>
                      {statusBadge(detail.conversation.status)}
                      {detail.conversation.handoffRequestedAt && (
                        <Badge variant="warning" size="sm">
                          已请求转人工
                        </Badge>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span>{MEMBERSHIP_LABELS[detail.user.membershipLevel] || detail.user.membershipLevel}</span>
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
                    <Button variant="outline" size="sm" onClick={() => void loadProfile()} disabled={profileLoading}>
                      <Lock className="h-4 w-4" />
                      {profileLoading ? "加载中..." : "查看顾问画像"}
                    </Button>
                  )}
                  {canWrite && detail.actions.canResumeAi && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void runAction("resume_ai")}
                      disabled={actionLoading !== null}
                    >
                      <RefreshCw className="h-4 w-4" />
                      恢复 AI
                    </Button>
                  )}
                  {canWrite && detail.actions.canClose && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void runAction("close")}
                      disabled={actionLoading !== null}
                    >
                      <XCircle className="h-4 w-4" />
                      结束会话
                    </Button>
                  )}
                </div>
              </div>

              {profileError && (
                <div className="mx-4 mt-4 rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-xs text-status-danger-strong">
                  {profileError}
                </div>
              )}

              {profile && (
                <div className="mx-4 mt-4 rounded-card border border-line bg-surface-subtle p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium text-ink">
                      <Lock className="h-4 w-4 text-ink-muted" />
                      顾问画像
                    </div>
                    <button
                      type="button"
                      onClick={() => setProfile(null)}
                      className="text-xs text-ink-muted hover:text-ink"
                    >
                      收起
                    </button>
                  </div>
                  {profileEntries.length === 0 ? (
                    <p className="text-xs text-ink-muted">暂无画像信息</p>
                  ) : (
                    <dl className="grid gap-2 sm:grid-cols-2">
                      {profileEntries.map(([key, value]) => (
                        <div key={key} className="rounded-control bg-surface px-3 py-2 ring-1 ring-line-subtle">
                          <dt className="text-[11px] text-ink-faint">{key}</dt>
                          <dd className="mt-0.5 whitespace-pre-wrap text-xs leading-relaxed text-ink">
                            {value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <p className="mt-2 text-[11px] text-ink-faint">
                    画像包含过敏、孕期、医美等敏感健康信息，本次查看已写入审计日志。
                  </p>
                </div>
              )}

              <div className="flex-1 space-y-3 overflow-y-auto p-4">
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
                          "max-w-[85%] rounded-card px-3.5 py-2.5 text-sm shadow-sm",
                          messageTone(message.senderType)
                        )}
                      >
                        <div className="mb-1 flex items-center gap-2 text-[11px] opacity-70">
                          <span>{SENDER_LABELS[message.senderType] || message.senderType}</span>
                          <span>{formatDateTime(message.createdAt)}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words leading-relaxed">{message.content}</p>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-line p-4">
                {!canWrite ? (
                  <p className="text-xs text-ink-muted">当前账号没有客服会话回复权限。</p>
                ) : (
                  <div className="space-y-2">
                    <textarea
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                      placeholder="输入给用户的回复，支持换行，最多 2000 字"
                      maxLength={2000}
                      rows={3}
                      className="w-full resize-y rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition focus:border-brand-primary focus:ring-2 focus:ring-brand-primary/15"
                    />
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[11px] text-ink-faint">
                        {reply.length}/2000 · 回复后会话将转为人工接待
                      </span>
                      <Button
                        size="sm"
                        onClick={() => void sendReply()}
                        disabled={!reply.trim() || sending}
                      >
                        <Send className="h-4 w-4" />
                        {sending ? "发送中..." : "发送回复"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="p-8">
              <Empty title="会话加载失败" description="请刷新后重试。" />
            </div>
          )}
        </PanelCard>
      </div>
    </div>
  );
}
