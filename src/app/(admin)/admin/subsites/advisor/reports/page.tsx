"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { AdminSearchInput, DataTable, ListToolbar, PageStack } from "@/components/admin";
import type { Column } from "@/components/admin/DataTable";
import { PageHeader } from "@/components/admin/PageHeader";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { apiGet } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import type {
  AdvisorGlobalReportListItem,
  AdvisorGlobalReportListPayload,
} from "@/types/advisor-report";

const PAGE_SIZE = 20;
const DAYS_OPTIONS = [
  { value: "7", label: "近 7 天" },
  { value: "30", label: "近 30 天" },
  { value: "90", label: "近 90 天" },
  { value: "all", label: "全部时间" },
];
const SOURCE_OPTIONS = [
  { value: "all", label: "全部来源" },
  { value: "ai", label: "AI 文案" },
  { value: "fallback", label: "规则兜底" },
];

function reportHref(item: AdvisorGlobalReportListItem): string {
  return `/admin/subsites/advisor/reports/${encodeURIComponent(
    item.sessionId
  )}?userId=${encodeURIComponent(item.userId)}`;
}

function sourceBadge(item: AdvisorGlobalReportListItem) {
  if (item.narrativeSource === "ai") return <Badge variant="success">AI 文案</Badge>;
  if (item.narrativeSource === "fallback") return <Badge variant="warning">规则兜底</Badge>;
  return <Badge variant="secondary">未记录</Badge>;
}

function userLabel(item: AdvisorGlobalReportListItem): string {
  return item.user.nickname || item.user.phoneMasked || "未命名用户";
}

export default function AdvisorReportListPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const takeLatest = useLatestRequest();

  const q = searchParams.get("q")?.trim() ?? "";
  const daysParam = searchParams.get("days") || "30";
  const days = DAYS_OPTIONS.some((option) => option.value === daysParam) ? daysParam : "30";
  const sourceParam = searchParams.get("source") || "all";
  const source = SOURCE_OPTIONS.some((option) => option.value === sourceParam)
    ? sourceParam
    : "all";
  const page = Math.max(1, Math.floor(Number(searchParams.get("page") || "1") || 1));

  const [data, setData] = useState<AdvisorGlobalReportListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const updateParams = (updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(updates).forEach(([key, value]) => {
      if (!value) params.delete(key);
      else params.set(key, value);
    });
    if (!("page" in updates)) params.delete("page");
    const query = params.toString();
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
  };

  const load = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const response = await apiGet<AdvisorGlobalReportListPayload>(
        "/api/admin/subsites/advisor/reports",
        { q: q || undefined, days, source, page, limit: PAGE_SIZE }
      );
      if (!isLatest()) return;
      setData(response);
    } catch (err) {
      if (!isLatest()) return;
      setError(err instanceof Error ? err.message : "加载测肤报告失败，请稍后重试");
      setData(null);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [days, page, q, source, takeLatest]);

  useEffect(() => {
    deferInEffect(load);
  }, [load]);

  const filterCount = Number(Boolean(q)) + Number(days !== "30") + Number(source !== "all");
  const rows = data?.reports ?? [];

  const columns: Column<AdvisorGlobalReportListItem>[] = [
    {
      key: "completedAt",
      title: "完成时间",
      width: "168px",
      render: (_, item) => (
        <span className="whitespace-nowrap tabular-nums text-ink-secondary">
          {formatDateTime(item.completedAt)}
        </span>
      ),
    },
    {
      key: "user",
      title: "用户",
      render: (_, item) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink">{userLabel(item)}</p>
          <p className="mt-0.5 truncate text-xs text-ink-muted">
            {item.user.phoneMasked || item.userId}
          </p>
        </div>
      ),
    },
    {
      key: "skinTypeLabel",
      title: "肤质",
      width: "96px",
      render: (_, item) => item.skinTypeLabel || <span className="text-ink-muted">—</span>,
    },
    {
      key: "overallScore",
      title: "评分",
      width: "72px",
      numeric: true,
      render: (_, item) =>
        item.overallScore == null ? (
          <span className="text-ink-muted">—</span>
        ) : (
          <span className="font-medium tabular-nums text-ink">{item.overallScore}</span>
        ),
    },
    {
      key: "narrativeSource",
      title: "文案",
      width: "96px",
      render: (_, item) => (
        <span title={item.fallbackReason ?? undefined}>{sourceBadge(item)}</span>
      ),
    },
    {
      key: "expired",
      title: "状态",
      width: "84px",
      render: (_, item) =>
        item.expired ? (
          <Badge variant="warning">已过期</Badge>
        ) : (
          <Badge variant="success">有效</Badge>
        ),
    },
    {
      key: "actions",
      title: "",
      width: "72px",
      render: (_, item) => (
        <Link
          href={reportHref(item)}
          onClick={(event) => event.stopPropagation()}
          className="inline-flex h-8 items-center rounded-control px-2 text-sm font-medium text-brand-primary transition-colors hover:bg-surface-subtle"
        >
          查看
        </Link>
      ),
    },
  ];

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="测肤报告"
        description="跨用户查看已关联账号的报告摘要；打开详情会写入审计日志。"
        actions={
          <Button asChild variant="outline" size="sm" leftIcon={<ArrowLeft className="h-4 w-4" />}>
            <Link href="/admin/subsites/advisor">返回测肤概览</Link>
          </Button>
        }
      />

      <ListToolbar
        activeCount={filterCount}
        onClear={() => updateParams({ q: null, days: null, source: null, page: null })}
      >
        <AdminSearchInput
          value={q}
          onCommit={(next) => updateParams({ q: next || null })}
          ariaLabel="搜索测肤报告"
          placeholder="搜索昵称 / 手机号 / 用户 ID / 会话 ID"
          className="min-w-[220px] flex-1"
        />
        <div className="w-28 shrink-0">
          <Select
            aria-label="报告时间范围"
            size="sm"
            value={days}
            onChange={(event) => updateParams({ days: event.target.value })}
            options={DAYS_OPTIONS}
            className="h-8 w-full"
          />
        </div>
        <div className="w-32 shrink-0">
          <Select
            aria-label="报告文案来源"
            size="sm"
            value={source}
            onChange={(event) => updateParams({ source: event.target.value })}
            options={SOURCE_OPTIONS}
            className="h-8 w-full"
          />
        </div>
      </ListToolbar>

      <DataTable
        ariaLabel="测肤报告列表"
        columns={columns}
        data={rows}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        rowKey="sessionId"
        onRowClick={(item) => router.push(reportHref(item))}
        isFiltered={filterCount > 0}
        onClearFilters={() => updateParams({ q: null, days: null, source: null, page: null })}
        emptyText="暂无测肤报告"
        minWidth="760px"
        mobileCard={(item) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{userLabel(item)}</p>
                <p className="mt-0.5 truncate text-xs text-ink-muted">
                  {item.user.phoneMasked || item.userId}
                </p>
              </div>
              <Badge variant={item.expired ? "warning" : "success"}>
                {item.expired ? "已过期" : "有效"}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
              <span>{formatDateTime(item.completedAt)}</span>
              <span>{item.skinTypeLabel || "肤质未记录"}</span>
              <span>
                评分{" "}
                <span className="tabular-nums text-ink">
                  {item.overallScore == null ? "—" : item.overallScore}
                </span>
              </span>
              {sourceBadge(item)}
            </div>
            <Link
              href={reportHref(item)}
              className="inline-flex h-9 items-center text-sm font-medium text-brand-primary"
            >
              查看报告
            </Link>
          </div>
        )}
        pagination={{
          page: data?.pagination.page ?? page,
          pageSize: data?.pagination.limit ?? PAGE_SIZE,
          total: data?.pagination.total ?? 0,
          onChange: (next) => updateParams({ page: String(next) }),
        }}
      />
    </PageStack>
  );
}
