"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, Copy, ExternalLink, Info, KeyRound, RefreshCw } from "lucide-react";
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
  CRON_EXPIRE_CERTIFICATES: "过期证书定时处理",
  ADMIN_SSO_SYNC_UPDATE: "同步管理员 SSO 资料",
};

const formatCount = (value: number) => value.toLocaleString("zh-CN");

function baAuditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? BA_WORKBENCH_ACTION_LABELS[action] ?? action;
}

function EmergencyAccountCard({
  account,
  onReset,
}: {
  account: BaEmergencyAccount;
  onReset: () => void;
}) {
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
    >
      {account.exists ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {account.isBanned ? (
              <Badge variant="danger">已禁用</Badge>
            ) : account.enabled ? (
              <Badge variant="success">已启用</Badge>
            ) : (
              <Badge variant="secondary">未启用</Badge>
            )}
            <Badge variant={account.totpConfigured ? "success" : "warning"}>
              {account.totpConfigured ? "TOTP 已配置" : "TOTP 未配置"}
            </Badge>
            <Badge variant={account.authSource === "local" ? "outline" : "warning"}>
              {account.authSource === "local" ? "本地账号" : "非本地账号"}
            </Badge>
          </div>
          <DescriptionList columns={2} density="compact">
            <DescriptionItem label="用户名" mono>
              {account.username}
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
              onClick={onReset}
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
      )}
    </SummaryModalCard>
  );
}

function RecentComplaintsPanel({ items }: { items: BaComplaintListItem[] }) {
  const latest = items[0];
  const summary = latest
    ? `最新：${latest.descriptionPreview} · ${formatRelativeTime(latest.createdAt)}`
    : "暂无举报";
  const needsAttention = items.some(
    (item) => item.status === "PENDING" || item.status === "INVESTIGATING"
  );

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
    >
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">新的 BA 举报会显示在这里。</p>
      ) : (
        <div className="space-y-3">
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
    >
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">BA 工作台的管理操作会显示在这里。</p>
      ) : (
        <div className="space-y-3">
          <ul className="divide-y divide-line-subtle">
            {items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink">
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

function BaEntrances({
  canReadCertificates,
  canReadComplaints,
  canManageAdmins,
}: {
  canReadCertificates: boolean;
  canReadComplaints: boolean;
  canManageAdmins: boolean;
}) {
  const links = [
    ...(canReadCertificates
      ? [
          { label: "证书管理", href: "/admin/subsites/ba/certificates" },
          { label: "待审列表", href: "/admin/subsites/ba/certificates?status=PENDING" },
          { label: "到期列表", href: "/admin/subsites/ba/certificates?status=UPCOMING" },
        ]
      : []),
    ...(canReadComplaints ? [{ label: "举报处理", href: "/admin/messages?source=ba" }] : []),
    ...(canManageAdmins ? [{ label: "管理员管理", href: "/admin/admins" }] : []),
  ];
  if (links.length === 0) return null;

  return (
    <nav
      aria-label="子站快捷入口"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs"
    >
      <span className="font-medium text-ink/70">子站入口</span>
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className="inline-flex items-center gap-1 text-ink-muted transition-colors hover:text-brand-primary focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
        >
          {link.label}
          <ChevronRight className="h-3 w-3 opacity-60" aria-hidden="true" />
        </Link>
      ))}
    </nav>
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
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-2 h-3 w-48" />
        <div
          className={cn(
            "mt-4 grid grid-cols-2 gap-4",
            withComplaints ? "sm:grid-cols-4" : "sm:grid-cols-3"
          )}
        >
          {Array.from({ length: withComplaints ? 4 : 3 }).map((_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-6 w-12" />
              <Skeleton className="h-3 w-20" />
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-4 w-28" />
        </div>
      </PanelCard>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-20" />
        <div
          className={cn(
            "grid items-start gap-3",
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
  const [copied, setCopied] = useState(false);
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
      setCopied(false);
      setResetResult(data);
      success("应急密码已重置，请立即保存新密码");
      void load("refresh");
    } catch (err) {
      showError(err instanceof ApiError ? err.message : "重置应急密码失败");
    } finally {
      setResetting(false);
    }
  };

  const handleCopyPassword = async () => {
    if (!resetResult) return;
    try {
      await navigator.clipboard.writeText(resetResult.password);
      setCopied(true);
      success("新密码已复制");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showError("复制失败，请手动选择密码");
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

  const overviewItems: StatStripItem[] = [];
  if (dashboard) {
    const { certificates, complaints } = dashboard;
    overviewItems.push({
      label: "待审证书",
      value: formatCount(certificates.pending),
      description: certificates.pending > 0 ? "等待核发或驳回" : "暂无待审证书",
      tone: certificates.pending > 0 ? "warning" : undefined,
    });
    overviewItems.push({
      label: "30 天内到期",
      value: formatCount(certificates.expiring30d),
      description: certificates.expiring30d > 0 ? "临近有效期，请关注" : "近期无到期证书",
      tone: certificates.expiring30d > 0 ? "warning" : undefined,
    });
    if (canReadComplaints) {
      overviewItems.push({
        label: "待处理举报",
        value: formatCount(complaints.pending),
        description:
          complaints.investigating > 0
            ? `调查中 ${formatCount(complaints.investigating)} 条`
            : complaints.pending > 0
              ? "等待调查处理"
              : "暂无待处理举报",
        tone: complaints.pending > 0 ? "warning" : undefined,
      });
    }
    overviewItems.push({
      label: "有效证书",
      value: formatCount(certificates.valid),
      description: `累计 ${formatCount(certificates.total)} 张`,
    });
  }

  const detailCardCount = 1 + (canReadComplaints ? 1 : 0) + (emergencyAccount ? 1 : 0);

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="BA 证书平台"
        description="品牌授权、证书与打假举报运营概览"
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
          <PanelCard
            title="运行概览"
            description={
              canReadComplaints ? "证书、经销商与举报处理的核心指标。" : "证书与经销商等基础指标。"
            }
            padding="sm"
          >
            <StatStrip items={overviewItems} />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line pt-3 text-xs">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-muted">
                <span>
                  经销商{" "}
                  <span className="font-medium tabular-nums text-ink">
                    {formatCount(dashboard.dealers.total)}
                  </span>
                </span>
                <span>
                  管理员{" "}
                  <span className="font-medium tabular-nums text-ink">
                    {formatCount(dashboard.admins.total)}
                  </span>
                  （SSO {formatCount(dashboard.admins.sso)} · 本地{" "}
                  {formatCount(dashboard.admins.local)}）
                </span>
                {canReadComplaints && (
                  <span>
                    本月已解决举报{" "}
                    <span className="font-medium tabular-nums text-ink">
                      {formatCount(dashboard.complaints.resolvedThisMonth)}
                    </span>
                  </span>
                )}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ink">服务状态</span>
                {serviceStatus && (
                  <Badge variant={serviceStatus.variant} title={serviceStatus.title}>
                    {serviceStatus.label}
                  </Badge>
                )}
                {dashboard.generatedAt && (
                  <time
                    dateTime={dashboard.generatedAt}
                    title={`概览更新于 ${formatMonthDayTime(dashboard.generatedAt)}`}
                    className="text-ink-muted"
                  >
                    更新于 {formatRelativeTime(dashboard.generatedAt)}
                  </time>
                )}
              </span>
            </div>
          </PanelCard>

          <div className="flex flex-col gap-3">
            <SectionHeading
              title="运营明细"
              description="应急账号、最近举报与工作台审计。"
              size="md"
            />
            <div
              className={cn(
                "grid items-start gap-3",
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

      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2 text-xs text-ink-muted">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <p>
            BA 管理员由主站统一管理，BA 工作台不提供本地管理员创建；仅保留 break-glass 应急账号。
          </p>
        </div>
        <BaEntrances
          canReadCertificates={canReadCertificates}
          canReadComplaints={canReadComplaints}
          canManageAdmins={canManageAdmins}
        />
      </div>

      <ConfirmDialog
        open={resetOpen}
        onClose={() => {
          if (!resetting) setResetOpen(false);
        }}
        onConfirm={handleResetEmergencyPassword}
        title="重置 BA 应急密码"
        description="当前应急密码会立即失效，新密码只显示一次。确认继续？"
        type="danger"
        confirmText="重置密码"
        loading={resetting}
      />

      <Modal
        open={!!resetResult}
        onClose={() => {
          setResetResult(null);
          setCopied(false);
        }}
        title="新的应急账号密码"
        size="md"
        closeOnBackdrop={false}
        closeOnEscape={false}
        showCloseButton={false}
        footer={
          <div className="flex justify-end">
            <Button
              onClick={() => {
                setResetResult(null);
                setCopied(false);
              }}
            >
              我已保存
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
            <code className="mt-1 block rounded-control bg-surface-hover px-3 py-2.5 font-mono text-sm">
              {resetResult?.username}
            </code>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-muted">新密码</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-control bg-surface-hover px-3 py-2.5 font-mono text-sm">
                {resetResult?.password}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => void handleCopyPassword()}
                leftIcon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              >
                {copied ? "已复制" : "复制"}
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
