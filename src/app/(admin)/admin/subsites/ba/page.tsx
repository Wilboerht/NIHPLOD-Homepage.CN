"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  CalendarClock,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FileClock,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
  Users,
} from "lucide-react";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { formatMonthDayTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { PageHeader } from "@/components/admin/PageHeader";
import { AdminHubTabs } from "@/components/admin/AdminHubTabs";
import {
  Alert,
  DescriptionItem,
  DescriptionList,
  ErrorState,
  IconButton,
  PageStack,
  PanelCard,
  SectionHeading,
  StatStrip,
  StatusBadge,
  SummaryModalCard,
  type StatStripItem,
} from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { buildBaAdminLink } from "@/lib/ba-admin-link";
import { AUDIT_ACTION_LABELS } from "@/lib/audit-labels";
import type { BaComplaintListItem } from "@/lib/ba-complaints";
import type {
  BaDashboardData,
  BaDashboardDegradedReason,
  BaDashboardPayload,
  BaEmergencyAccount,
} from "@/types/ba-dashboard";

const DEGRADED_REASON_LABELS: Record<BaDashboardDegradedReason, string> = {
  not_configured: "内部 API 未配置",
  unauthorized: "内部 API 鉴权失败",
  rate_limited: "请求过于频繁，请稍后重试",
  upstream_error: "请稍后重试",
};

const BA_WORKBENCH_ACTION_LABELS: Record<string, string> = {
  RENDER_CERTIFICATE_ARTIFACT: "生成证书文件",
  CREATE_CERTIFICATE_PENDING: "生成待审证书",
  CRON_EXPIRE_CERTIFICATES: "过期证书定时处理",
  ADMIN_SSO_SYNC_UPDATE: "同步管理员 SSO 资料",
};

const formatCount = (value: number) => value.toLocaleString("zh-CN");

function baAuditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? BA_WORKBENCH_ACTION_LABELS[action] ?? "其他操作";
}

function EmergencyAccountCard({
  account,
  onReset,
}: {
  account: BaEmergencyAccount;
  onReset: () => void;
}) {
  const { success, error: showError } = useToast();
  const statusLabel = account.isBanned ? "已禁用" : account.enabled ? "已启用" : "未启用";
  const summary = account.exists
    ? `${statusLabel} · ${account.totpConfigured ? "TOTP 已配置" : "TOTP 未配置"} · ${
        account.authSource === "local" ? "本地账号" : "非本地账号"
      }`
    : "未创建 · 请运行 npm run init:break-glass";
  const needsAttention =
    !account.exists ||
    account.isBanned ||
    !account.totpConfigured ||
    account.authSource !== "local";
  const copyUsername = async () => {
    try {
      await navigator.clipboard.writeText(account.username);
      success("用户名已复制");
    } catch {
      showError("复制失败，请手动选择复制");
    }
  };

  return (
    <SummaryModalCard
      title={
        <span className="flex flex-wrap items-center gap-2">
          <KeyRound className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          应急账号
          {needsAttention && <Badge variant="warning">需处理</Badge>}
        </span>
      }
      summary={summary}
      modalTitle="应急账号"
      modalDescription="主站登录异常时的 break-glass 备用访问；敏感操作会写入审计日志。"
      modalSize="md"
      className="flex h-full flex-col"
    >
      {({ close }) =>
        account.exists ? (
          <div className="space-y-4">
            <DescriptionList columns={2} density="compact">
              <DescriptionItem label="用户名">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate font-mono text-sm">{account.username}</span>
                  <IconButton label="复制用户名" onClick={() => void copyUsername()}>
                    <Copy className="h-3.5 w-3.5" />
                  </IconButton>
                </span>
              </DescriptionItem>
              <DescriptionItem label="状态">
                {account.isBanned ? (
                  <Badge variant="danger">已禁用</Badge>
                ) : account.enabled ? (
                  <Badge variant="success">已启用</Badge>
                ) : (
                  <Badge variant="secondary">未启用</Badge>
                )}
              </DescriptionItem>
              <DescriptionItem label="TOTP">
                <Badge variant={account.totpConfigured ? "success" : "warning"}>
                  {account.totpConfigured ? "已配置" : "未配置"}
                </Badge>
              </DescriptionItem>
              <DescriptionItem label="认证来源">
                {account.authSource === "local" ? "本地账号" : "非本地账号"}
              </DescriptionItem>
              <DescriptionItem label="最近登录">
                {formatMonthDayTime(account.lastLoginAt)}
              </DescriptionItem>
              <DescriptionItem label="BA 角色">{account.role ?? "—"}</DescriptionItem>
            </DescriptionList>
            <div className="flex flex-col gap-3 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-ink-muted">
                密码只保存哈希，无法查看原密码；重置后新密码只显示一次，请立即保存。
              </p>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 self-start sm:self-auto"
                onClick={() => {
                  close();
                  onReset();
                }}
                leftIcon={<KeyRound className="h-4 w-4" />}
              >
                重置密码
              </Button>
            </div>
          </div>
        ) : (
          <Alert tone="warning" density="sm" title="尚未创建应急账号">
            请在 BA 服务器运行{" "}
            <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-ink">
              npm run init:break-glass
            </code>{" "}
            初始化后再回到本页查看。
          </Alert>
        )
      }
    </SummaryModalCard>
  );
}

function RecentComplaintsPanel({ items }: { items: BaComplaintListItem[] }) {
  const latest = items[0];
  const summary = latest
    ? `最新：${latest.descriptionPreview} · ${formatRelativeTime(latest.createdAt)}`
    : "暂无举报";
  const pendingCount = items.filter(
    (item) => item.status === "PENDING" || item.status === "INVESTIGATING"
  ).length;
  const needsAttention = pendingCount > 0;

  return (
    <SummaryModalCard
      title={
        <span className="flex flex-wrap items-center gap-2">
          最近举报
          {needsAttention && <Badge variant="warning">待处理</Badge>}
        </span>
      }
      summary={summary}
      modalTitle="最近举报"
      modalDescription="最新 BA 举报与处理状态。"
      modalSize="lg"
      className="flex h-full flex-col"
    >
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">新的 BA 举报会显示在这里。</p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
            <span>共 {items.length} 条</span>
            {pendingCount > 0 && (
              <span className="text-status-warning-strong">待处理 {pendingCount} 条</span>
            )}
          </div>
          <ul className="-mx-2 divide-y divide-line-subtle">
            {items.map((item) => (
              <li key={item.id}>
                <Link
                  href={`/admin/messages?source=ba&id=${encodeURIComponent(item.id)}`}
                  className="group flex items-start justify-between gap-3 rounded-control px-2 py-2.5 transition-colors hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink group-hover:text-brand-primary">
                      {item.descriptionPreview}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-muted">
                      {item.channel && <span className="truncate">{item.channel}</span>}
                      <time dateTime={item.createdAt} title={formatMonthDayTime(item.createdAt)}>
                        {formatRelativeTime(item.createdAt)}
                      </time>
                      {item.evidenceCount > 0 && <span>{item.evidenceCount} 份证据</span>}
                    </span>
                  </span>
                  <StatusBadge domain="baComplaint" status={item.status} className="mt-0.5" />
                </Link>
              </li>
            ))}
          </ul>
          <div className="flex justify-end border-t border-line pt-2">
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/messages?source=ba" aria-label="查看全部 BA 举报">
                查看全部
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>
      )}
    </SummaryModalCard>
  );
}

function RecentAuditPanel({
  items,
  canViewAudit,
}: {
  items: BaDashboardData["recentAudit"];
  canViewAudit: boolean;
}) {
  const latest = items[0];
  const summary = latest
    ? `最新：${baAuditActionLabel(latest.action)} · ${
        latest.actorName || "系统"
      } · ${formatRelativeTime(latest.createdAt)}`
    : "暂无审计记录";

  return (
    <SummaryModalCard
      title="最近审计"
      summary={summary}
      modalTitle="最近审计"
      modalDescription="BA 工作台最近的管理操作。"
      modalSize="lg"
      className="flex h-full flex-col"
    >
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">BA 工作台的管理操作会显示在这里。</p>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-muted">最近 {items.length} 条操作记录</p>
          <ul className="divide-y divide-line-subtle">
            {items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink" title={item.action}>
                  {baAuditActionLabel(item.action)}
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-ink-muted">
                  <span className="max-w-32 truncate">{item.actorName || "系统"}</span>
                  <time dateTime={item.createdAt} title={formatMonthDayTime(item.createdAt)}>
                    {formatRelativeTime(item.createdAt)}
                  </time>
                </span>
              </li>
            ))}
          </ul>
          {canViewAudit && (
            <div className="flex justify-end border-t border-line pt-2">
              <Button asChild variant="ghost" size="sm">
                <a
                  href={buildBaAdminLink("/workbench/audit-logs")}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  BA 审计
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </Button>
            </div>
          )}
        </div>
      )}
    </SummaryModalCard>
  );
}

function BaDashboardSkeleton({
  withComplaints,
  withEmergency,
}: {
  withComplaints: boolean;
  withEmergency: boolean;
}) {
  const detailCards = 1 + (withComplaints ? 1 : 0) + (withEmergency ? 1 : 0);
  return (
    <div className="flex flex-col gap-4" role="status" aria-busy="true">
      <span className="sr-only">正在加载 BA 概览</span>
      <PanelCard padding="sm">
        <div className="grid grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-3 xl:auto-cols-fr xl:grid-flow-col xl:gap-x-0 xl:gap-y-0 xl:divide-x xl:divide-line">
          {Array.from({ length: withComplaints ? 6 : 5 }).map((_, index) => (
            <div key={index} className="min-w-0 xl:px-4 xl:first:pl-0 xl:last:pr-0">
              <Skeleton className="h-3 w-14" />
              <Skeleton className="mt-2 h-6 w-12" />
              <Skeleton className="mt-1.5 h-3 w-24" />
            </div>
          ))}
        </div>
      </PanelCard>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-20" />
        <div
          className={cn(
            "grid items-stretch gap-3",
            detailCards >= 3 ? "lg:grid-cols-3" : detailCards === 2 ? "lg:grid-cols-2" : ""
          )}
        >
          {Array.from({ length: detailCards }).map((_, index) => (
            <PanelCard key={index} padding="sm">
              <div className="flex items-center justify-between gap-2">
                <div className="space-y-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-3 w-48" />
                </div>
                <Skeleton className="h-3 w-12" />
              </div>
            </PanelCard>
          ))}
        </div>
      </div>
    </div>
  );
}

function BaDashboardContent() {
  const { can } = useAdminPermissions();
  const [payload, setPayload] = useState<BaDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetResult, setResetResult] = useState<{ username: string; password: string } | null>(
    null
  );
  const [copiedField, setCopiedField] = useState<"username" | "password" | "both" | null>(null);
  const payloadRef = useRef<BaDashboardPayload | null>(null);
  const takeLatest = useLatestRequest();
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();

  const withStepUp = async <T,>(action: () => Promise<T>): Promise<T | null> => {
    try {
      return await action();
    } catch (err) {
      if (!isTotpRequired(err)) throw err;
      const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
      if (!verified) return null;
      return action();
    }
  };

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      const isLatest = takeLatest();
      if (mode === "initial") setLoading(true);
      else setRefreshing(true);
      try {
        const data = await apiGet<BaDashboardPayload>("/api/admin/subsites/ba/overview");
        if (!isLatest()) return;
        if (data.degraded || !data.dashboard) {
          const reason = data.reason ? DEGRADED_REASON_LABELS[data.reason] : "请稍后重试";
          if (payloadRef.current?.dashboard) {
            // 已有数据时上游降级：保留上次快照，等待下次刷新恢复
            setStaleError(`BA 服务暂时不可用：${reason}`);
            return;
          }
          const nextPayload: BaDashboardPayload = {
            ...data,
            dashboard: data.dashboard ?? null,
            degraded: true,
          };
          payloadRef.current = nextPayload;
          setPayload(nextPayload);
          setError(null);
          setStaleError(null);
          return;
        }
        payloadRef.current = data;
        setPayload(data);
        setError(null);
        setStaleError(null);
      } catch (err) {
        if (!isLatest()) return;
        const message = err instanceof ApiError ? err.message : "加载 BA 概览失败，请稍后重试";
        if (payloadRef.current?.dashboard) {
          // 已有数据时刷新失败：保留上次快照，页面顶部提示
          setStaleError(message);
          return;
        }
        payloadRef.current = null;
        setPayload(null);
        setError(message);
      } finally {
        if (isLatest()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [takeLatest]
  );

  useEffect(() => {
    deferInEffect(() => load("initial"));
  }, [load]);

  const handleResetEmergencyPassword = async () => {
    setResetting(true);
    try {
      const data = await withStepUp(() =>
        apiPost<{ username: string; password: string }>(
          "/api/admin/subsites/ba/emergency-account/reset-password",
          {}
        )
      );
      if (!data) return;
      setResetOpen(false);
      setCopiedField(null);
      setResetResult(data);
      success("应急密码已重置，请立即保存新密码");
      void load("refresh");
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "重置应急密码失败");
    } finally {
      setResetting(false);
    }
  };

  const copyCredential = async (text: string, field: "username" | "password" | "both") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      success(
        field === "both"
          ? "账号和密码已复制"
          : field === "username"
            ? "用户名已复制"
            : "新密码已复制"
      );
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      showError("复制失败，请手动选择复制");
    }
  };

  const dashboard = payload?.dashboard ?? null;
  const canOpenWorkbench = can("ba:access") || can("ba:admin");
  const canViewAudit = can("ba:admin");
  const canManageAdmins = can("admins:read");
  const canReadCertificates = can("ba:certificates:read");
  const canReadComplaints =
    payload?.canReadComplaints ??
    (can("ba:complaints:read") ||
      can("ba:complaints:write") ||
      can("ba:complaints:delete") ||
      can("ba:complaints:sensitive:read"));
  const emergencyAccount =
    dashboard && payload?.canManageEmergencyAccount ? (dashboard.emergencyAccount ?? null) : null;
  const canManageEmergencyAccount = payload?.canManageEmergencyAccount ?? can("ba:admin");
  const recentComplaints = dashboard?.complaints.recent ?? [];
  const recentAudit = dashboard?.recentAudit ?? [];

  const serviceStatus = staleError
    ? { label: "数据可能过期", variant: "warning" as const, title: staleError }
    : payload?.degraded
      ? {
          label: "服务降级",
          variant: "warning" as const,
          title: payload.reason ? DEGRADED_REASON_LABELS[payload.reason] : undefined,
        }
      : dashboard
        ? {
            label: "服务正常",
            variant: "success" as const,
            title: `概览更新于 ${formatMonthDayTime(dashboard.generatedAt)}`,
          }
        : null;

  const detailCardCount = 1 + (canReadComplaints ? 1 : 0) + (emergencyAccount ? 1 : 0);

  const overviewItems: StatStripItem[] = dashboard
    ? [
        {
          label: "待审证书",
          value: formatCount(dashboard.certificates.pending),
          description: dashboard.certificates.pending > 0 ? "等待核发或驳回" : undefined,
          tone: dashboard.certificates.pending > 0 ? "warning" : "default",
          icon: <FileClock className="h-3.5 w-3.5" />,
          href: canReadCertificates ? "/admin/subsites/ba/certificates?status=PENDING" : undefined,
        },
        {
          label: "30 天内到期",
          value: formatCount(dashboard.certificates.expiring30d),
          description: dashboard.certificates.expiring30d > 0 ? "临近有效期，请关注" : undefined,
          tone: dashboard.certificates.expiring30d > 0 ? "warning" : "default",
          icon: <CalendarClock className="h-3.5 w-3.5" />,
          href: canReadCertificates ? "/admin/subsites/ba/certificates?status=UPCOMING" : undefined,
        },
        ...(canReadComplaints
          ? [
              {
                label: "待处理举报",
                value: formatCount(dashboard.complaints.pending),
                description:
                  dashboard.complaints.investigating > 0
                    ? `调查中 ${formatCount(dashboard.complaints.investigating)} · 本月解决 ${formatCount(dashboard.complaints.resolvedThisMonth)}`
                    : `本月已解决 ${formatCount(dashboard.complaints.resolvedThisMonth)}`,
                tone:
                  dashboard.complaints.pending > 0 ? ("warning" as const) : ("default" as const),
                icon: <ShieldAlert className="h-3.5 w-3.5" />,
                href: "/admin/messages?source=ba",
              },
            ]
          : []),
        {
          label: "有效证书",
          value: formatCount(dashboard.certificates.valid),
          description: `累计 ${formatCount(dashboard.certificates.total)} 张`,
          icon: <ShieldCheck className="h-3.5 w-3.5" />,
        },
        {
          label: "经销商",
          value: formatCount(dashboard.dealers.total),
          icon: <Store className="h-3.5 w-3.5" />,
        },
        {
          label: "管理员",
          value: formatCount(dashboard.admins.total),
          description: `SSO ${formatCount(dashboard.admins.sso)} · 本地 ${formatCount(dashboard.admins.local)}`,
          icon: <Users className="h-3.5 w-3.5" />,
          href: canManageAdmins ? "/admin/admins" : undefined,
        },
      ]
    : [];

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="BA 证书平台"
        description="品牌授权、证书与打假举报运营概览"
        accessory={
          serviceStatus ? (
            <span className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <Badge variant={serviceStatus.variant} title={serviceStatus.title}>
                {serviceStatus.label}
              </Badge>
              {dashboard?.generatedAt && (
                <span title={`概览更新于 ${formatMonthDayTime(dashboard.generatedAt)}`}>
                  更新于 {formatRelativeTime(dashboard.generatedAt)}
                </span>
              )}
            </span>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load(payloadRef.current?.dashboard ? "refresh" : "initial")}
              loading={loading || refreshing}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              刷新
            </Button>
            {canOpenWorkbench && (
              <Button asChild size="sm">
                <a href={buildBaAdminLink("/workbench")} target="_blank" rel="noopener noreferrer">
                  打开 BA 工作台
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </Button>
            )}
          </div>
        }
      />

      <AdminHubTabs section="ba" />

      {staleError && dashboard && (
        <Alert
          tone="warning"
          title="数据可能不是最新"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load("refresh")}
              loading={refreshing}
            >
              重试
            </Button>
          }
        >
          {staleError}（上次更新于 {formatMonthDayTime(dashboard.generatedAt)}）
        </Alert>
      )}

      {!loading &&
        !dashboard &&
        (error ? (
          <ErrorState
            title="加载 BA 服务概览失败"
            description={error}
            action={
              <Button variant="outline" size="sm" onClick={() => void load("initial")}>
                重试
              </Button>
            }
          />
        ) : payload?.degraded ? (
          <Alert
            tone="warning"
            title="BA 服务暂时不可用"
            action={
              <Button variant="outline" size="sm" onClick={() => void load("initial")}>
                重试
              </Button>
            }
          >
            {payload.reason ? DEGRADED_REASON_LABELS[payload.reason] : "请稍后重试"}
          </Alert>
        ) : null)}

      {loading && !dashboard ? (
        <BaDashboardSkeleton
          withComplaints={canReadComplaints}
          withEmergency={canManageEmergencyAccount}
        />
      ) : dashboard ? (
        <>
          <PanelCard padding="sm" title="运行概览">
            <StatStrip items={overviewItems} layout="responsive" />
          </PanelCard>

          <div className="flex flex-col gap-3">
            <SectionHeading title="运营明细" size="md" />
            <div
              className={cn(
                "grid items-stretch gap-3",
                detailCardCount >= 3
                  ? "lg:grid-cols-3"
                  : detailCardCount === 2
                    ? "lg:grid-cols-2"
                    : ""
              )}
            >
              {emergencyAccount && (
                <EmergencyAccountCard
                  account={emergencyAccount}
                  onReset={() => setResetOpen(true)}
                />
              )}
              {canReadComplaints && <RecentComplaintsPanel items={recentComplaints} />}
              <RecentAuditPanel items={recentAudit} canViewAudit={canViewAudit} />
            </div>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={resetOpen}
        onClose={() => {
          if (!resetting) setResetOpen(false);
        }}
        onConfirm={handleResetEmergencyPassword}
        title="重置 BA 应急密码"
        description={`当前应急密码会立即失效，新密码只显示一次。${
          emergencyAccount ? `账号：${emergencyAccount.username}。` : ""
        }确认继续？`}
        type="danger"
        confirmText="重置密码"
        loading={resetting}
      />

      <Modal
        open={!!resetResult}
        onClose={() => {
          setResetResult(null);
          setCopiedField(null);
        }}
        title="新的应急账号密码"
        size="md"
        closeOnBackdrop={false}
        closeOnEscape={false}
        showCloseButton={false}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              onClick={() =>
                void copyCredential(
                  `用户名：${resetResult?.username ?? ""}\n密码：${resetResult?.password ?? ""}`,
                  "both"
                )
              }
              leftIcon={
                copiedField === "both" ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <Copy className="h-4 w-4" />
                )
              }
            >
              {copiedField === "both" ? "已复制" : "复制账号和密码"}
            </Button>
            <Button
              onClick={() => {
                setResetResult(null);
                setCopiedField(null);
              }}
            >
              我已保存并关闭
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Alert tone="warning" density="md" icon={null} role="status">
            新密码只显示一次。关闭后无法再次查看，请立即保存到密码管理器。
          </Alert>
          <div>
            <p className="text-xs font-medium text-ink-muted">用户名</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-control bg-surface-hover px-3 py-2.5 font-mono text-sm">
                {resetResult?.username}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => void copyCredential(resetResult?.username ?? "", "username")}
                leftIcon={
                  copiedField === "username" ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )
                }
              >
                {copiedField === "username" ? "已复制" : "复制"}
              </Button>
            </div>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-muted">新密码</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="min-w-0 flex-1 select-all break-all rounded-control bg-surface-hover px-3 py-2.5 font-mono text-sm">
                {resetResult?.password}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => void copyCredential(resetResult?.password ?? "", "password")}
                leftIcon={
                  copiedField === "password" ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )
                }
              >
                {copiedField === "password" ? "已复制" : "复制"}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      {totpModal}
    </PageStack>
  );
}

export default function BaSubsiteDashboardPage() {
  return (
    <RequirePermission permissions={["ba:access", "ba:admin"]}>
      <BaDashboardContent />
    </RequirePermission>
  );
}
