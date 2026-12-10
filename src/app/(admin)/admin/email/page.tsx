"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  ListChecks,
  Mail,
  MessagesSquare,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  Reply,
  Send,
  Settings2,
  Star,
  Wrench,
} from "lucide-react";
import {
  AdminSearchInput,
  Alert,
  InlineError,
  PageStack,
  RequirePermission,
  SegmentedControl,
} from "@/components/admin";
import { PageHeader } from "@/components/admin/PageHeader";
import { PanelCard } from "@/components/admin/PanelCard";
import { AccountManager } from "@/components/admin/email/AccountManager";
import { ComposeDialog, type ComposeInitial } from "@/components/admin/email/ComposeDialog";
import { SendQueueDialog } from "@/components/admin/email/SendQueueDialog";
import { ThreadDialog } from "@/components/admin/email/ThreadDialog";
import { DraftDialog } from "@/components/admin/email/DraftDialog";
import type {
  EmailAccountSummary,
  EmailAdminCredentialInfo,
  EmailDetail,
  EmailListItem,
  EmailSettings,
} from "@/components/admin/email/types";
import { EMAIL_FOLDER_LABELS, EMAIL_FOLDERS, type EmailFolder } from "@/lib/email/folders";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Pagination } from "@/components/ui/Pagination";
import { Skeleton } from "@/components/ui/Skeleton";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;

interface MessagesResponse {
  items: EmailListItem[];
  pagination: { page: number; pageSize: number; total: number };
  unreadTotal: number;
}

function replySubject(subject: string): string {
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

export default function AdminEmailPage() {
  return (
    <RequirePermission permission="email:read">
      <AdminEmailContent />
    </RequirePermission>
  );
}

function AdminEmailContent() {
  const toast = useToast();
  const { can } = useAdminPermissions();
  const canWrite = can("email:write");
  const canManageAccounts = can("email:accounts:write");
  const canViewCredential = can("email:credentials:read");

  const [accounts, setAccounts] = useState<EmailAccountSummary[]>([]);
  const [settings, setSettings] = useState<EmailSettings>({ signatureText: null, updatedAt: null });
  const [credential, setCredential] = useState<EmailAdminCredentialInfo | null>(null);

  const [accountId, setAccountId] = useState("");
  const [folder, setFolder] = useState<EmailFolder>("INBOX");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<EmailListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmailDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncPollRef = useRef<number | null>(null);

  const [composeOpen, setComposeOpen] = useState(false);
  const [composeInitial, setComposeInitial] = useState<ComposeInitial | undefined>();
  const [accountManagerOpen, setAccountManagerOpen] = useState(false);
  const [sendQueueOpen, setSendQueueOpen] = useState(false);
  const [threadMessageId, setThreadMessageId] = useState<string | null>(null);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [repairingAttachments, setRepairingAttachments] = useState(false);

  const defaultAccountId =
    accounts.find((account) => account.isEnabled && account.isDefaultSender)?.id ??
    accounts.find((account) => account.isEnabled)?.id;
  const failedAccounts = accounts.filter((account) => account.isEnabled && account.lastSyncError);

  const refreshNavCounts = useCallback(() => {
    window.dispatchEvent(new CustomEvent("admin:nav-counts-refresh"));
  }, []);

  const loadAccounts = useCallback(async () => {
    try {
      const data = await apiGet<{ accounts: EmailAccountSummary[] }>("/api/admin/email/accounts");
      setAccounts(data.accounts);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "加载邮箱账号失败");
    }
  }, [toast]);

  const loadSettings = useCallback(async () => {
    try {
      const data = await apiGet<EmailSettings>("/api/admin/email/settings");
      setSettings(data);
    } catch {
      // ignore
    }
  }, []);

  const loadCredential = useCallback(async () => {
    if (!canViewCredential) return;
    try {
      const data = await apiGet<EmailAdminCredentialInfo>("/api/admin/email/admin-credential");
      setCredential(data);
    } catch {
      // ignore
    }
  }, [canViewCredential]);

  const loadMessages = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) setListLoading(true);
      try {
        const data = await apiGet<MessagesResponse>("/api/admin/email/messages", {
          accountId: accountId || undefined,
          folder,
          unread: unreadOnly ? "1" : "0",
          search: search || undefined,
          page,
          pageSize: PAGE_SIZE,
        });
        setItems(data.items);
        setTotal(data.pagination.total);
        setUnreadTotal(data.unreadTotal);
        setListError(false);
      } catch {
        if (!options.silent) {
          setListError(true);
          toast.error("加载邮件列表失败");
        }
      } finally {
        if (!options.silent) setListLoading(false);
      }
    },
    [accountId, folder, unreadOnly, search, page, toast]
  );

  const loadDetail = useCallback(
    async (id: string, options: { showImages?: boolean } = {}) => {
      setDetailLoading(true);
      try {
        const data = await apiGet<EmailDetail>(
          `/api/admin/email/messages/${id}${options.showImages ? "?images=1" : ""}`
        );
        setDetail(data);
        setDetailError(false);
        if (!data.message.isRead && canWrite) {
          await apiPatch(`/api/admin/email/messages/${id}`, { isRead: true }).catch(
            () => undefined
          );
          setDetail((current) =>
            current ? { ...current, message: { ...current.message, isRead: true } } : current
          );
          await loadMessages({ silent: true });
          refreshNavCounts();
        }
      } catch {
        setDetailError(true);
        toast.error("加载邮件详情失败");
      } finally {
        setDetailLoading(false);
      }
    },
    [canWrite, loadMessages, refreshNavCounts, toast]
  );

  useEffect(() => {
    deferInEffect(() => {
      void loadAccounts();
      void loadSettings();
      void loadCredential();
    });
  }, [loadAccounts, loadSettings, loadCredential]);

  useEffect(() => {
    deferInEffect(loadMessages);
  }, [loadMessages]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadMessages({ silent: true });
      }
    }, 20000);
    return () => window.clearInterval(timer);
  }, [loadMessages]);

  useEffect(() => {
    return () => {
      if (syncPollRef.current !== null) {
        window.clearInterval(syncPollRef.current);
        syncPollRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    deferInEffect(() => {
      setReplyText("");
      setDetail(null);
      setShowRemoteImages(false);
      if (selectedId) void loadDetail(selectedId);
    });
  }, [selectedId, loadDetail]);

  const startSyncPolling = useCallback(() => {
    if (syncPollRef.current !== null) {
      window.clearInterval(syncPollRef.current);
    }
    let ticks = 0;
    syncPollRef.current = window.setInterval(() => {
      ticks += 1;
      if (document.visibilityState === "visible") {
        void loadMessages({ silent: true });
        void loadAccounts();
      }
      if (ticks >= 20) {
        if (syncPollRef.current !== null) {
          window.clearInterval(syncPollRef.current);
          syncPollRef.current = null;
        }
        refreshNavCounts();
      }
    }, 15000);
  }, [loadMessages, loadAccounts, refreshNavCounts]);

  const manualSync = async () => {
    if (syncing) return;
    const selected = accounts.find((account) => account.id === accountId);
    if (selected && !selected.isEnabled) {
      toast.error("该邮箱已停用，无法同步");
      return;
    }
    setSyncing(true);
    try {
      const result = await apiPost<{ started: boolean; message?: string }>(
        "/api/admin/email/sync",
        accountId ? { accountId } : {}
      );
      toast.success(result.message || "同步已开始，稍后自动刷新");
      startSyncPolling();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  };

  const repairAttachments = async () => {
    if (repairingAttachments) return;
    setRepairingAttachments(true);
    try {
      const result = await apiPost<{ started: boolean; message?: string }>(
        "/api/admin/email/attachments/repair"
      );
      toast.success(result.message || "附件修复与补扫已开始");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "附件维护启动失败");
    } finally {
      setRepairingAttachments(false);
    }
  };

  const syncAccountById = useCallback(
    async (id: string) => {
      try {
        const result = await apiPost<{ started: boolean; message?: string }>(
          "/api/admin/email/sync",
          { accountId: id }
        );
        toast.success(result.message || "同步已开始，稍后自动刷新");
        startSyncPolling();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "同步失败");
      }
    },
    [startSyncPolling, toast]
  );

  const toggleRemoteImages = async () => {
    if (!detail || detailLoading) return;
    const next = !showRemoteImages;
    setShowRemoteImages(next);
    await loadDetail(detail.message.id, { showImages: next });
  };

  const toggleStar = async () => {
    if (!detail || !canWrite) return;
    const next = !detail.message.isStarred;
    try {
      await apiPatch(`/api/admin/email/messages/${detail.message.id}`, { isStarred: next });
      setDetail({ ...detail, message: { ...detail.message, isStarred: next } });
      setItems((current) =>
        current.map((item) => (item.id === detail.message.id ? { ...item, isStarred: next } : item))
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  };

  const markUnread = async () => {
    if (!detail || !canWrite) return;
    try {
      await apiPatch(`/api/admin/email/messages/${detail.message.id}`, { isRead: false });
      setDetail({ ...detail, message: { ...detail.message, isRead: false } });
      await loadMessages({ silent: true });
      refreshNavCounts();
      toast.success("已标记为未读");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  };

  const sendQuickReply = async () => {
    if (!detail || !canWrite || !replyText.trim() || sendingReply) return;
    const form = new FormData();
    form.set("accountId", detail.message.accountId);
    form.set("to", detail.message.fromAddress);
    form.set("subject", replySubject(detail.message.subject));
    form.set("text", replyText.trim());
    form.set("addSignature", "1");
    form.set("inReplyToId", detail.message.id);
    setSendingReply(true);
    try {
      await apiPost("/api/admin/email/send", form, { timeoutMs: 120000 });
      toast.success("回复已发送");
      setReplyText("");
      await loadDetail(detail.message.id);
      await loadMessages({ silent: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "发送失败");
    } finally {
      setSendingReply(false);
    }
  };

  const openCompose = (initial?: ComposeInitial) => {
    setComposeInitial(initial);
    setComposeOpen(true);
  };

  const openReply = () => {
    if (!detail) return;
    openCompose({
      accountId: detail.message.accountId,
      to: detail.message.fromAddress,
      subject: replySubject(detail.message.subject),
      inReplyToId: detail.message.id,
    });
  };

  const emptyDetail = useMemo(
    () => (
      <Empty
        icon={<Mail className="h-8 w-8" />}
        title="选择一封邮件"
        description="从左侧列表选择邮件查看正文、附件并直接回复。"
      />
    ),
    []
  );

  return (
    <PageStack>
      <PageHeader
        title="邮件服务"
        description="共享邮箱收件箱、发信与企微提醒；账号密码与阿里云管理入口集中在此。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={syncing}
              onClick={() => void manualSync()}
              disabled={!canWrite}
            >
              立即同步
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Wrench className="h-4 w-4" />}
              loading={repairingAttachments}
              disabled={!canManageAccounts}
              onClick={() => void repairAttachments()}
            >
              附件维护
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Settings2 className="h-4 w-4" />}
              onClick={() => setAccountManagerOpen(true)}
            >
              邮箱管理
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<ListChecks className="h-4 w-4" />}
              onClick={() => setSendQueueOpen(true)}
            >
              发送队列
            </Button>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<FileText className="h-4 w-4" />}
              onClick={() => setDraftsOpen(true)}
            >
              草稿
            </Button>
            <Button
              size="sm"
              leftIcon={<PenLine className="h-4 w-4" />}
              onClick={() =>
                openCompose(defaultAccountId ? { accountId: defaultAccountId } : undefined)
              }
              disabled={!canWrite}
            >
              写邮件
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<ExternalLink className="h-4 w-4" />}
              onClick={() =>
                window.open(
                  credential?.consoleUrl ?? "https://qiye.aliyun.com/",
                  "_blank",
                  "noopener,noreferrer"
                )
              }
            >
              邮箱服务管理
            </Button>
          </div>
        }
      />

      {failedAccounts.length > 0 && (
        <Alert
          tone="warning"
          density="sm"
          title="邮箱同步异常"
          action={
            <Button size="sm" variant="outline" onClick={() => setAccountManagerOpen(true)}>
              查看邮箱管理
            </Button>
          }
        >
          <span className="line-clamp-2">
            {failedAccounts
              .slice(0, 3)
              .map((account) => account.address)
              .join("、")}
            {failedAccounts.length > 3 ? ` 等 ${failedAccounts.length} 个邮箱` : ""}：
            {failedAccounts[0].lastSyncError}
          </span>
        </Alert>
      )}

      <div className="grid gap-4 xl:h-[72vh] xl:min-h-[560px] xl:grid-cols-[380px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 space-y-3 border-b border-line p-4">
            <AdminSearchInput
              value={search}
              onCommit={(next) => {
                setSearch(next);
                setPage(1);
              }}
              ariaLabel="搜索邮件"
              placeholder="搜索主题 / 发件人 / 正文"
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="选择邮箱"
                value={accountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  setPage(1);
                  setSelectedId(null);
                }}
                className="h-8 min-w-0 flex-1 basis-40 rounded-control border border-line bg-surface px-2 text-sm text-ink"
              >
                <option value="">全部邮箱</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.address}
                  </option>
                ))}
              </select>
              <SegmentedControl<EmailFolder>
                ariaLabel="邮件文件夹"
                size="sm"
                value={folder}
                options={EMAIL_FOLDERS.map((value) => ({
                  value,
                  label: EMAIL_FOLDER_LABELS[value],
                }))}
                onChange={(next) => {
                  setFolder(next);
                  setUnreadOnly(false);
                  setPage(1);
                  setSelectedId(null);
                }}
              />
              {folder === "INBOX" && (
                <Button
                  size="sm"
                  variant={unreadOnly ? "warning-outline" : "outline"}
                  onClick={() => {
                    setUnreadOnly((value) => !value);
                    setPage(1);
                  }}
                >
                  仅未读
                  {unreadTotal > 0 && <span className="tabular-nums">{unreadTotal}</span>}
                </Button>
              )}
              <span className="ml-auto text-xs text-ink-muted">共 {total} 封</span>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto max-xl:max-h-[60vh]">
            {listLoading ? (
              <div className="space-y-2 p-3">
                {Array.from({ length: 6 }).map((_, index) => (
                  <Skeleton key={index} className="h-20 rounded-control" />
                ))}
              </div>
            ) : listError ? (
              <div className="flex h-full min-h-[280px] items-center justify-center p-6">
                <Empty
                  title="邮件列表加载失败"
                  description="请检查网络后重试。"
                  action={
                    <Button variant="outline" size="sm" onClick={() => void loadMessages()}>
                      重新加载
                    </Button>
                  }
                />
              </div>
            ) : items.length === 0 ? (
              <div className="flex h-full min-h-[320px] items-center justify-center p-6">
                <Empty title="暂无邮件" description="同步后新邮件会出现在这里。" />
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
                          {!item.isRead && (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-brand-primary" />
                          )}
                          <span className="truncate text-sm font-medium text-ink">
                            {item.fromName || item.fromAddress}
                          </span>
                          {item.isStarred && (
                            <Star className="text-status-warning h-3.5 w-3.5 fill-current" />
                          )}
                          {item.isBounce && (
                            <Badge size="sm" variant="warning">
                              退信
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1 line-clamp-1 text-sm text-ink-secondary">
                          {item.subject || "（无主题）"}
                        </p>
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-muted">
                          {item.snippet || "（无正文摘要）"}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-xs text-ink-muted">
                          {formatRelativeTime(item.receivedAt)}
                        </div>
                        <div className="mt-1 flex items-center justify-end gap-1">
                          {item.attachmentCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-xs text-ink-muted">
                              <Paperclip className="h-3 w-3" />
                              {item.attachmentCount}
                            </span>
                          )}
                          <Badge size="sm" variant="secondary">
                            {item.accountAddress}
                          </Badge>
                        </div>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {total > 0 && (
            <div className="shrink-0 border-t border-line px-4 py-2">
              <Pagination
                page={page}
                pageSize={PAGE_SIZE}
                total={total}
                onChange={(next) => {
                  setPage(next);
                  setSelectedId(null);
                }}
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
              {emptyDetail}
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
                title="邮件加载失败"
                description="请重试或刷新页面。"
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => selectedId && void loadDetail(selectedId)}
                  >
                    重试
                  </Button>
                }
              />
            </div>
          ) : detail ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-line p-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedId(null)}
                      className="rounded-full p-1.5 text-ink-muted hover:bg-surface-hover xl:hidden"
                      aria-label="返回邮件列表"
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </button>
                    <h2 className="min-w-0 truncate text-base font-medium text-ink">
                      {detail.message.subject || "（无主题）"}
                    </h2>
                    {!detail.message.isRead && (
                      <Badge size="sm" variant="warning">
                        未读
                      </Badge>
                    )}
                    {detail.message.isBounce && (
                      <Badge size="sm" variant="warning">
                        退信
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    {detail.message.fromName
                      ? `${detail.message.fromName} <${detail.message.fromAddress}>`
                      : detail.message.fromAddress}
                    {" · "}
                    {formatDateTime(detail.message.receivedAt)}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    收件：
                    {detail.message.to
                      .map((entry) => entry.address)
                      .filter(Boolean)
                      .join(", ") || "-"}
                    {detail.message.cc.length > 0 &&
                      ` · 抄送：${detail.message.cc
                        .map((entry) => entry.address)
                        .filter(Boolean)
                        .join(", ")}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    leftIcon={<MessagesSquare className="h-4 w-4" />}
                    onClick={() => setThreadMessageId(detail.message.id)}
                  >
                    会话
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    leftIcon={<ImageIcon className="h-4 w-4" />}
                    loading={detailLoading}
                    onClick={() => void toggleRemoteImages()}
                  >
                    {showRemoteImages ? "隐藏图片" : "显示图片"}
                  </Button>
                  {canWrite && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<Reply className="h-4 w-4" />}
                        onClick={openReply}
                      >
                        回复
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        leftIcon={
                          <Star
                            className={cn("h-4 w-4", detail.message.isStarred && "fill-current")}
                          />
                        }
                        onClick={() => void toggleStar()}
                      >
                        {detail.message.isStarred ? "取消星标" : "星标"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        leftIcon={<MailOpen className="h-4 w-4" />}
                        onClick={() => void markUnread()}
                      >
                        标为未读
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <iframe
                  title="邮件正文"
                  sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                  srcDoc={detail.message.renderedHtml}
                  className="h-[420px] w-full rounded-control border border-line bg-white xl:h-[52vh]"
                />
                {detail.attachments.length > 0 && (
                  <div className="mt-4 space-y-2">
                    <h3 className="text-sm font-medium text-ink-muted">
                      附件（{detail.attachments.length}）
                    </h3>
                    <ul className="space-y-1.5">
                      {detail.attachments.map((attachment) => {
                        const infected = attachment.scanStatus === "INFECTED";
                        const blocked = attachment.blocked ?? infected;
                        const content = (
                          <>
                            <Paperclip className="h-4 w-4 shrink-0 text-ink-muted" />
                            <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
                            {attachment.isDangerous && (
                              <Badge size="sm" variant="danger">
                                可执行
                              </Badge>
                            )}
                            {infected && (
                              <Badge
                                size="sm"
                                variant="danger"
                                title={attachment.scanSignature ?? undefined}
                              >
                                已隔离
                              </Badge>
                            )}
                            {attachment.scanStatus === "ERROR" && (
                              <Badge size="sm" variant={blocked ? "danger" : "warning"}>
                                {blocked ? "已阻断" : "扫描失败"}
                              </Badge>
                            )}
                            {attachment.scanStatus === "CLEAN" && (
                              <Badge size="sm" variant="success">
                                已扫描
                              </Badge>
                            )}
                            <span className="shrink-0 text-xs text-ink-muted">
                              {(attachment.sizeBytes / 1024).toFixed(0)} KB
                            </span>
                          </>
                        );
                        return (
                          <li key={attachment.id}>
                            {blocked ? (
                              <div className="flex items-center gap-2 rounded-control border border-line bg-surface-muted px-3 py-2 text-sm text-ink-muted">
                                {content}
                              </div>
                            ) : (
                              <a
                                href={`/api/admin/email/attachments/${attachment.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-2 rounded-control border border-line px-3 py-2 text-sm text-ink hover:bg-surface-muted"
                              >
                                {content}
                              </a>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>

              {canWrite && (
                <div className="shrink-0 border-t border-line p-4">
                  <Textarea
                    aria-label="快速回复内容"
                    value={replyText}
                    onChange={(event) => setReplyText(event.target.value)}
                    rows={3}
                    placeholder={`回复 ${detail.message.fromAddress}，自动附加签名`}
                    className="resize-y"
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      className="text-xs text-brand-primary hover:underline"
                      onClick={openReply}
                    >
                      抄送/附件/完整写信
                    </button>
                    <Button
                      size="sm"
                      leftIcon={<Send className="h-4 w-4" />}
                      loading={sendingReply}
                      disabled={!replyText.trim()}
                      onClick={() => void sendQuickReply()}
                    >
                      发送回复
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center p-8">
              <Empty title="邮件加载失败" description="请刷新后重试。" />
            </div>
          )}
        </PanelCard>
      </div>

      {listError && <InlineError message="邮件列表暂时无法加载，请稍后重试。" />}

      <ComposeDialog
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        accounts={accounts}
        defaultAccountId={defaultAccountId}
        initial={composeInitial}
        onSent={() => {
          void loadMessages({ silent: true });
          if (selectedId) void loadDetail(selectedId);
        }}
      />

      <SendQueueDialog
        open={sendQueueOpen}
        onClose={() => setSendQueueOpen(false)}
        canRetry={canWrite}
      />

      <ThreadDialog
        open={threadMessageId !== null}
        messageId={threadMessageId}
        onClose={() => setThreadMessageId(null)}
        onSelect={(id) => {
          setSelectedId(id);
          setThreadMessageId(null);
        }}
      />

      <DraftDialog
        open={draftsOpen}
        onClose={() => setDraftsOpen(false)}
        onOpenDraft={(draft) => {
          openCompose({
            draftId: draft.id,
            accountId: draft.accountId,
            to: draft.to.join(", "),
            cc: draft.cc.join(", "),
            bcc: draft.bcc.join(", "),
            subject: draft.subject,
            bodyHtml: draft.html || "<p></p>",
            addSignature: draft.addSignature,
            draftAttachments: draft.attachments,
            inReplyToId: draft.inReplyToId ?? undefined,
          });
        }}
      />

      <AccountManager
        open={accountManagerOpen}
        onClose={() => setAccountManagerOpen(false)}
        accounts={accounts}
        settings={settings}
        canManage={canManageAccounts}
        canSync={canWrite}
        canViewCredential={canViewCredential}
        credential={credential}
        onChanged={() => {
          void loadAccounts();
          void loadMessages({ silent: true });
        }}
        onSettingsChanged={(next) => setSettings(next)}
        onCredentialChanged={() => void loadCredential()}
        onSyncAccount={syncAccountById}
      />
    </PageStack>
  );
}
