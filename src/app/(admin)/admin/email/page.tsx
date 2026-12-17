"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  ListChecks,
  Mail,
  MessagesSquare,
  MailOpen,
  MoreHorizontal,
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
import { DEFAULT_EMAIL_SIGNATURE } from "@/lib/email/signature";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dropdown } from "@/components/ui/Dropdown";
import { Empty } from "@/components/ui/Empty";
import { Skeleton } from "@/components/ui/Skeleton";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { apiGet, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isEmailSyncAlertRelevant } from "@/lib/email/sync-policy";

const PAGE_SIZE = 20;

interface MessagesResponse {
  items: EmailListItem[];
  pagination: { page: number; pageSize: number; total: number };
  unreadTotal: number;
}

function replySubject(subject: string): string {
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

/** 静默刷新第一页时保留已加载的后续页，并用最新数据覆盖同 ID 的已读/星标状态。 */
function mergeLatestPage(current: EmailListItem[], incoming: EmailListItem[]): EmailListItem[] {
  const latestIds = new Set(incoming.map((item) => item.id));
  return [...incoming, ...current.filter((item) => !latestIds.has(item.id))];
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
  const { requireTotp, totpModal } = useTotpConfirm();

  const withStepUp = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      try {
        return await action();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return null;
        return action();
      }
    },
    [requireTotp]
  );

  const [accounts, setAccounts] = useState<EmailAccountSummary[]>([]);
  const [settings, setSettings] = useState<EmailSettings>({
    signatureText: null,
    signatureEnabled: DEFAULT_EMAIL_SIGNATURE.enabled,
    brandName: DEFAULT_EMAIL_SIGNATURE.brandName,
    tagline: DEFAULT_EMAIL_SIGNATURE.tagline,
    website: DEFAULT_EMAIL_SIGNATURE.website,
    contactEmail: DEFAULT_EMAIL_SIGNATURE.contactEmail,
    contactPhone: DEFAULT_EMAIL_SIGNATURE.contactPhone,
    contactWechat: DEFAULT_EMAIL_SIGNATURE.contactWechat,
    address: DEFAULT_EMAIL_SIGNATURE.address,
    footerText: DEFAULT_EMAIL_SIGNATURE.footerText,
    accentColor: DEFAULT_EMAIL_SIGNATURE.accentColor,
    updatedAt: null,
  });
  const [credential, setCredential] = useState<EmailAdminCredentialInfo | null>(null);

  const [accountId, setAccountId] = useState("");
  const [folder, setFolder] = useState<EmailFolder>("INBOX");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [search, setSearch] = useState("");

  const [items, setItems] = useState<EmailListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [loadedPages, setLoadedPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadedPagesRef = useRef(1);
  const loadingMoreRef = useRef(false);
  const listEpochRef = useRef(0);
  const firstPageSeqRef = useRef(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EmailDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const detailSeqRef = useRef(0);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const [frameHeight, setFrameHeight] = useState<number | null>(null);
  const frameLoadRef = useRef(0);
  const frameObserverRef = useRef<ResizeObserver | null>(null);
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
  const failedAccounts = accounts.filter((account) => isEmailSyncAlertRelevant(account));
  const showAccountBadge = accountId === "";
  const hasMore = items.length > 0 && loadedPages < Math.max(1, Math.ceil(total / PAGE_SIZE));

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

  const fetchMessagesPage = useCallback(
    async (pageNumber: number) =>
      apiGet<MessagesResponse>("/api/admin/email/messages", {
        accountId: accountId || undefined,
        folder,
        unread: unreadOnly ? "1" : "0",
        search: search || undefined,
        page: pageNumber,
        pageSize: PAGE_SIZE,
      }),
    [accountId, folder, unreadOnly, search]
  );

  const loadMessages = useCallback(
    async (options: { silent?: boolean } = {}) => {
      const seq = ++firstPageSeqRef.current;
      if (!options.silent) setListLoading(true);
      try {
        const data = await fetchMessagesPage(1);
        if (seq !== firstPageSeqRef.current) return;
        setItems((current) =>
          options.silent && loadedPagesRef.current > 1
            ? mergeLatestPage(current, data.items)
            : data.items
        );
        setTotal(data.pagination.total);
        setUnreadTotal(data.unreadTotal);
        setListError(false);
      } catch {
        if (seq !== firstPageSeqRef.current) return;
        if (!options.silent) {
          setListError(true);
          toast.error("加载邮件列表失败");
        }
      } finally {
        if (!options.silent && seq === firstPageSeqRef.current) setListLoading(false);
      }
    },
    [fetchMessagesPage, toast]
  );

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const epoch = listEpochRef.current;
    const nextPage = loadedPagesRef.current + 1;
    try {
      const data = await fetchMessagesPage(nextPage);
      if (epoch !== listEpochRef.current) return;
      setItems((current) => {
        const knownIds = new Set(current.map((item) => item.id));
        return [...current, ...data.items.filter((item) => !knownIds.has(item.id))];
      });
      loadedPagesRef.current = nextPage;
      setLoadedPages(nextPage);
      setTotal(data.pagination.total);
      setUnreadTotal(data.unreadTotal);
      setListError(false);
    } catch {
      if (epoch === listEpochRef.current) toast.error("加载更多邮件失败");
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [fetchMessagesPage, toast]);

  const loadDetail = useCallback(
    async (id: string) => {
      const seq = ++detailSeqRef.current;
      setDetailLoading(true);
      try {
        const data = await apiGet<EmailDetail>(`/api/admin/email/messages/${id}`);
        if (seq !== detailSeqRef.current) return;
        setDetail(data);
        setDetailError(false);
        if (!data.message.isRead && canWrite) {
          await apiPatch(`/api/admin/email/messages/${id}`, { isRead: true }).catch(
            () => undefined
          );
          if (seq !== detailSeqRef.current) return;
          setDetail((current) =>
            current && current.message.id === id
              ? { ...current, message: { ...current.message, isRead: true } }
              : current
          );
          setItems((current) =>
            current.map((item) => (item.id === id ? { ...item, isRead: true } : item))
          );
          await loadMessages({ silent: true });
          refreshNavCounts();
        }
      } catch {
        if (seq !== detailSeqRef.current) return;
        setDetailError(true);
        toast.error("加载邮件详情失败");
      } finally {
        if (seq === detailSeqRef.current) setDetailLoading(false);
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
    listEpochRef.current += 1;
    deferInEffect(() => {
      loadedPagesRef.current = 1;
      setLoadedPages(1);
      void loadMessages();
    });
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
    detailSeqRef.current += 1;
    deferInEffect(() => {
      setReplyText("");
      setDetail(null);
      setShowRemoteImages(false);
      frameLoadRef.current += 1;
      setFrameHeight(null);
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
      const result = await withStepUp(() =>
        apiPost<{ started: boolean; message?: string }>(
          "/api/admin/email/sync",
          accountId ? { accountId } : {}
        )
      );
      if (!result) return;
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
      const result = await withStepUp(() =>
        apiPost<{ started: boolean; message?: string }>("/api/admin/email/attachments/repair")
      );
      if (!result) return;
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
        const result = await withStepUp(() =>
          apiPost<{ started: boolean; message?: string }>("/api/admin/email/sync", {
            accountId: id,
          })
        );
        if (!result) return;
        toast.success(result.message || "同步已开始，稍后自动刷新");
        startSyncPolling();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "同步失败");
      }
    },
    [startSyncPolling, toast, withStepUp]
  );

  const toggleRemoteImages = () => {
    if (!detail || detailLoading) return;
    frameObserverRef.current?.disconnect();
    frameObserverRef.current = null;
    setFrameHeight(null);
    setShowRemoteImages((value) => !value);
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
      setItems((current) =>
        current.map((item) => (item.id === detail.message.id ? { ...item, isRead: false } : item))
      );
      await loadMessages({ silent: true });
      refreshNavCounts();
      toast.success("已标记为未读");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  };

  const sendQuickReply = async () => {
    if (!detail || !canWrite || !replyText.trim() || sendingReply) return;
    // 邮件回复应优先使用 Reply-To（退订/工单/邮件列表等场景 from 不是真实收件人）
    const replyTo = detail.message.replyTo || detail.message.fromAddress;
    if (!replyTo) {
      toast.error("原邮件缺少回复地址");
      return;
    }
    const form = new FormData();
    form.set("accountId", detail.message.accountId);
    form.set("to", replyTo);
    form.set("subject", replySubject(detail.message.subject));
    form.set("text", replyText.trim());
    form.set("addSignature", "1");
    form.set("inReplyToId", detail.message.id);
    setSendingReply(true);
    try {
      const sent = await withStepUp(() =>
        apiPost("/api/admin/email/send", form, { timeoutMs: 120000 })
      );
      if (sent === null) return;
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

  const openCompose = useCallback((initial?: ComposeInitial) => {
    setComposeInitial(initial);
    setComposeOpen(true);
  }, []);

  const openReply = useCallback(() => {
    if (!detail) return;
    const replyTo = detail.message.replyTo || detail.message.fromAddress;
    if (!replyTo) {
      toast.error("原邮件缺少回复地址");
      return;
    }
    openCompose({
      accountId: detail.message.accountId,
      to: replyTo,
      subject: replySubject(detail.message.subject),
      inReplyToId: detail.message.id,
    });
  }, [detail, openCompose, toast]);

  const handleFrameLoad = useCallback((frame: HTMLIFrameElement) => {
    const loadId = ++frameLoadRef.current;
    const applyHeight = () => {
      if (loadId !== frameLoadRef.current) return;
      try {
        const doc = frame.contentDocument;
        if (!doc) return;
        const height = Math.max(
          doc.documentElement?.scrollHeight ?? 0,
          doc.body?.scrollHeight ?? 0
        );
        if (height > 0) {
          setFrameHeight(Math.min(Math.max(height + 4, 320), 12000));
        }
      } catch {
        // 读取失败时保留默认高度，由 iframe 自身滚动
      }
    };

    try {
      const doc = frame.contentDocument;
      frameObserverRef.current?.disconnect();
      frameObserverRef.current = null;
      if (doc && typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => applyHeight());
        observer.observe(doc.documentElement);
        if (doc.body) observer.observe(doc.body);
        frameObserverRef.current = observer;
      }
    } catch {
      // 跨域或读取失败时忽略，保留基础高度
    }

    applyHeight();
    window.setTimeout(applyHeight, 300);
  }, []);

  useEffect(() => {
    return () => {
      frameObserverRef.current?.disconnect();
      frameObserverRef.current = null;
    };
  }, []);

  const overlayOpen =
    composeOpen || accountManagerOpen || sendQueueOpen || draftsOpen || threadMessageId !== null;

  useEffect(() => {
    if (overlayOpen) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(
          "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']"
        )
      ) {
        return;
      }
      if (event.key === "j" || event.key === "k") {
        if (listLoading || items.length === 0) return;
        event.preventDefault();
        const currentIndex = selectedId ? items.findIndex((item) => item.id === selectedId) : -1;
        const nextIndex =
          event.key === "j"
            ? currentIndex < 0
              ? 0
              : Math.min(currentIndex + 1, items.length - 1)
            : currentIndex < 0
              ? items.length - 1
              : Math.max(currentIndex - 1, 0);
        const next = items[nextIndex];
        if (!next) return;
        if (next.id !== selectedId) setSelectedId(next.id);
        window.requestAnimationFrame(() => {
          document
            .querySelector<HTMLElement>(`[data-email-id="${next.id}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
        return;
      }
      if (event.key === "r" && canWrite && detail?.message.id === selectedId && !replyText.trim()) {
        event.preventDefault();
        openReply();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [items, selectedId, listLoading, canWrite, detail, replyText, overlayOpen, openReply]);

  const emptyDetail = useMemo(
    () => (
      <Empty
        icon={<Mail className="h-8 w-8" />}
        title="选择一封邮件"
        description="从左侧列表选择邮件查看正文、附件并直接回复；支持 j / k 快速切换。"
      />
    ),
    []
  );

  return (
    <PageStack className="xl:h-full xl:min-h-0">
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
              leftIcon={<Settings2 className="h-4 w-4" />}
              onClick={() => setAccountManagerOpen(true)}
            >
              邮箱管理
            </Button>
            <Dropdown
              align="end"
              triggerAriaLabel="更多邮件操作"
              menuAriaLabel="更多邮件操作"
              triggerClassName="h-[var(--btn-h-sm,2.25rem)] max-sm:min-h-11 items-center justify-center gap-[var(--btn-gap,0.5rem)] whitespace-nowrap border border-line-strong bg-surface px-[var(--btn-px-sm,0.75rem)] text-sm font-medium tracking-[var(--btn-tracking,0.025em)] text-ink/80 transition-all hover:bg-surface-muted active:scale-[var(--btn-active-scale,0.98)]"
              trigger={
                <>
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                  更多
                </>
              }
              items={[
                {
                  label: repairingAttachments ? "附件维护中..." : "附件维护",
                  icon: <Wrench className="h-4 w-4" aria-hidden="true" />,
                  disabled: repairingAttachments || !canManageAccounts,
                  onClick: () => void repairAttachments(),
                },
                {
                  label: "发送队列",
                  icon: <ListChecks className="h-4 w-4" aria-hidden="true" />,
                  onClick: () => setSendQueueOpen(true),
                },
                {
                  label: "草稿",
                  icon: <FileText className="h-4 w-4" aria-hidden="true" />,
                  onClick: () => setDraftsOpen(true),
                },
                {
                  label: "邮箱服务管理",
                  icon: <ExternalLink className="h-4 w-4" aria-hidden="true" />,
                  onClick: () =>
                    window.open(
                      credential?.consoleUrl ?? "https://qiye.aliyun.com/",
                      "_blank",
                      "noopener,noreferrer"
                    ),
                },
              ]}
            />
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
          </div>
        }
      />

      <div className="grid gap-4 xl:h-[calc(100dvh-14rem)] xl:min-h-[480px] xl:grid-cols-[420px_minmax(0,1fr)]">
        <PanelCard
          padding="none"
          className={cn("flex min-h-0 flex-col overflow-hidden", selectedId && "max-xl:hidden")}
        >
          <div className="shrink-0 space-y-2.5 border-b border-line p-3">
            {failedAccounts.length > 0 && (
              <Alert
                tone="warning"
                density="sm"
                title="邮箱持续同步异常"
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
            <AdminSearchInput
              value={search}
              onCommit={(next) => {
                setSearch(next);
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
                  setSelectedId(null);
                }}
              />
              {folder === "INBOX" && (
                <Button
                  size="sm"
                  variant={unreadOnly ? "warning-outline" : "outline"}
                  onClick={() => setUnreadOnly((value) => !value)}
                >
                  仅未读
                  {unreadTotal > 0 && <span className="tabular-nums">{unreadTotal}</span>}
                </Button>
              )}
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
                {items.map((item) => {
                  const unread = !item.isRead;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-email-id={item.id}
                      onClick={() => setSelectedId(item.id)}
                      aria-current={selectedId === item.id ? "true" : undefined}
                      title={item.subject || "（无主题）"}
                      className={cn(
                        "w-full px-3.5 py-2.5 text-left transition-colors",
                        selectedId === item.id ? "bg-surface-muted" : "hover:bg-surface-hover"
                      )}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {unread && (
                              <span className="h-2 w-2 shrink-0 rounded-full bg-brand-primary" />
                            )}
                            <span
                              className={cn(
                                "truncate text-sm",
                                unread ? "font-semibold text-ink" : "font-medium text-ink-secondary"
                              )}
                            >
                              {item.fromName || item.fromAddress}
                            </span>
                            {item.isStarred && (
                              <Star className="text-status-warning h-3.5 w-3.5 shrink-0 fill-current" />
                            )}
                            {item.isBounce && (
                              <Badge size="sm" variant="warning">
                                退信
                              </Badge>
                            )}
                          </div>
                          <p
                            className={cn(
                              "mt-0.5 truncate text-sm",
                              unread ? "text-ink" : "text-ink-secondary"
                            )}
                          >
                            {item.subject || "（无主题）"}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-ink-muted">
                            {item.snippet || "（无正文摘要）"}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="whitespace-nowrap text-xs text-ink-muted">
                            {formatRelativeTime(item.receivedAt)}
                          </span>
                          <div className="flex items-center justify-end gap-1.5">
                            {item.attachmentCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-xs text-ink-muted">
                                <Paperclip className="h-3 w-3" />
                                {item.attachmentCount}
                              </span>
                            )}
                            {showAccountBadge && (
                              <Badge size="sm" variant="secondary">
                                {item.accountAddress}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            {items.length > 0 &&
              (hasMore ? (
                <div className="border-t border-line-subtle p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    leftIcon={<ChevronDown className="h-4 w-4" />}
                    loading={loadingMore}
                    disabled={listLoading || loadingMore}
                    onClick={() => void loadMore()}
                  >
                    加载更多
                  </Button>
                </div>
              ) : loadedPages > 1 ? (
                <p className="border-t border-line-subtle py-3 text-center text-xs text-ink-faint">
                  已全部加载
                </p>
              ) : null)}
          </div>

          {total > 0 && !listLoading && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3.5 py-2">
              <span className="text-xs tabular-nums text-ink-muted">
                已显示 {Math.min(items.length, total)} / 共 {total} 封
              </span>
              <span className="hidden items-center gap-1.5 text-xs text-ink-muted xl:flex">
                <kbd className="rounded border border-line bg-surface-muted px-1 font-mono text-xs leading-4">
                  j
                </kbd>
                <kbd className="rounded border border-line bg-surface-muted px-1 font-mono text-xs leading-4">
                  k
                </kbd>
                <span>切换</span>
                {canWrite && (
                  <>
                    <kbd className="ml-1 rounded border border-line bg-surface-muted px-1 font-mono text-xs leading-4">
                      r
                    </kbd>
                    <span>回复</span>
                  </>
                )}
              </span>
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
          ) : detail && detail.message.id === selectedId ? (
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
                {!showRemoteImages && detail.message.hasRemoteImages && (
                  <div className="mb-2 rounded-control border border-line bg-surface-muted px-3 py-2 text-xs text-ink-muted">
                    远程图片默认屏蔽（可能包含追踪像素），点击右上角“显示图片”后通过安全代理加载。
                  </div>
                )}
                <iframe
                  key={`${detail.message.id}:${showRemoteImages ? "images" : "no-images"}`}
                  title="邮件正文"
                  sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
                  src={`/api/admin/email/messages/${encodeURIComponent(detail.message.id)}/frame${
                    showRemoteImages ? "?images=1" : ""
                  }`}
                  onLoad={(event) => handleFrameLoad(event.currentTarget)}
                  style={frameHeight !== null ? { height: frameHeight } : undefined}
                  className={cn(
                    "w-full rounded-control border border-line bg-white",
                    frameHeight === null && "h-[420px]"
                  )}
                />
                {detail.message.skippedAttachments.length > 0 && (
                  <Alert
                    tone="warning"
                    density="sm"
                    className="mt-4"
                    title="部分附件未同步到管理端"
                  >
                    有 {detail.message.skippedAttachments.length} 个附件超过本地同步上限（15MB）：
                    {detail.message.skippedAttachments.join("、")}
                    。请前往阿里云企业邮箱查看原邮件。
                  </Alert>
                )}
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
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                        event.preventDefault();
                        void sendQuickReply();
                      }
                    }}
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
                    <div className="flex items-center gap-2">
                      <span className="hidden text-xs text-ink-faint sm:inline">
                        Ctrl/⌘ + Enter 发送
                      </span>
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
                </div>
              )}
            </div>
          ) : detailError && !detailLoading ? (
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
          ) : (
            <div className="space-y-3 p-5">
              <Skeleton className="h-8 w-48" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-64 w-full" />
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
        withStepUp={withStepUp}
        onSent={() => {
          void loadMessages({ silent: true });
          if (selectedId) void loadDetail(selectedId);
        }}
      />

      <SendQueueDialog
        open={sendQueueOpen}
        onClose={() => setSendQueueOpen(false)}
        canRetry={canWrite}
        withStepUp={withStepUp}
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
        withStepUp={withStepUp}
      />
      {totpModal}
    </PageStack>
  );
}
