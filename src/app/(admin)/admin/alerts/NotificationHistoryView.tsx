"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Bell, Lock, RefreshCw } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { AdminHubTabs, DateRangeFilter, ListToolbar } from "@/components/admin";
import { PanelCard } from "@/components/admin/PanelCard";
import { ErrorState } from "@/components/admin/ErrorState";
import { Empty } from "@/components/ui/Empty";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Pagination } from "@/components/ui/Pagination";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useListQuery } from "@/hooks/useListQuery";
import { deferInEffect } from "@/hooks/deferInEffect";

interface AlertHistoryItem {
  id: string;
  action: string;
  outcome?: string | null;
  createdAt: string;
  title: string;
  type: string | null;
  ruleKey: string | null;
  eventKey: string | null;
  delivery: "sent" | "queued" | "failed" | "suppressed" | "skipped" | "partial" | null;
  lines: string[];
  linesRestricted: boolean;
  detailTruncated: boolean;
}

interface AlertHistoryPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface AlertHistoryResponse {
  items: AlertHistoryItem[];
  pagination: AlertHistoryPagination;
  generatedAt?: string;
}

const TYPE_LABELS: Record<string, string> = {
  admin: "管理群",
  ops: "运营群",
  contact: "留言",
  job: "招聘",
  points: "积分",
  redemption: "兑换",
};

const TYPE_OPTIONS = [
  { value: "", label: "全部类型" },
  ...Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label })),
];

const DELIVERY_OPTIONS = [
  { value: "", label: "全部投递状态" },
  { value: "sent", label: "已发送" },
  { value: "queued", label: "已入队重试" },
  { value: "failed", label: "发送失败" },
  { value: "suppressed", label: "已按路由静音" },
  { value: "skipped", label: "已跳过/未投递" },
  { value: "partial", label: "部分目标完成" },
];

const DEFAULT_PAGINATION: AlertHistoryPagination = {
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 1,
};

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

function DeliveryBadge({ delivery }: { delivery?: AlertHistoryItem["delivery"] }) {
  if (delivery === "sent") {
    return (
      <Badge variant="success" size="sm">
        已发送
      </Badge>
    );
  }
  if (delivery === "queued") {
    return (
      <Badge variant="warning" size="sm">
        已入队重试
      </Badge>
    );
  }
  if (delivery === "failed") {
    return (
      <Badge variant="danger" size="sm">
        发送失败
      </Badge>
    );
  }
  if (delivery === "suppressed") {
    return (
      <Badge variant="secondary" size="sm">
        已按路由静音
      </Badge>
    );
  }
  if (delivery === "skipped") {
    return (
      <Badge variant="secondary" size="sm">
        已跳过/未投递
      </Badge>
    );
  }
  if (delivery === "partial") {
    return (
      <Badge variant="warning" size="sm">
        部分目标完成
      </Badge>
    );
  }
  return (
    <Badge variant="warning" size="sm">
      已触发
    </Badge>
  );
}

function AlertsSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <PanelCard key={index} padding="sm">
          <Skeleton className="h-4 w-40 bg-surface-hover" />
          <Skeleton className="mt-2 h-3 w-64 bg-surface-muted" />
        </PanelCard>
      ))}
    </div>
  );
}

/** 企业微信通知发送流水（原告警历史页内容）。 */
export function NotificationHistoryView() {
  const { get, getNumber, update } = useListQuery();
  const takeLatest = useLatestRequest();
  // 与服务端 zod 限制保持一致，手改 URL 越界/非法值时收敛而不是直接 400
  const page = Math.min(getNumber("page", 1), 1000);
  const pageSize = Math.min(getNumber("pageSize", 20, 10), 100);
  const rawType = get("type");
  const type = TYPE_OPTIONS.some((option) => option.value === rawType) ? rawType : "";
  const rawDelivery = get("delivery");
  const delivery = DELIVERY_OPTIONS.some((option) => option.value === rawDelivery)
    ? rawDelivery
    : "";
  const rawStartDate = get("startDate");
  const startDate = DATE_PARAM_RE.test(rawStartDate) ? rawStartDate : "";
  const rawEndDate = get("endDate");
  const endDate = DATE_PARAM_RE.test(rawEndDate) ? rawEndDate : "";

  const [items, setItems] = useState<AlertHistoryItem[]>([]);
  const [pagination, setPagination] = useState<AlertHistoryPagination>(DEFAULT_PAGINATION);
  const [generatedAt, setGeneratedAt] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const data = await apiGet<AlertHistoryResponse>("/api/admin/alerts", {
        page,
        pageSize,
        type: type || undefined,
        delivery: delivery || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      if (!isLatest()) return;
      setItems(Array.isArray(data?.items) ? data.items : []);
      setPagination(data?.pagination ?? { ...DEFAULT_PAGINATION, page, pageSize });
      setGeneratedAt(data?.generatedAt);
    } catch (err) {
      if (!isLatest()) return;
      setItems([]);
      setPagination({ ...DEFAULT_PAGINATION, page, pageSize });
      setError(err instanceof ApiError ? err.message : "加载告警历史失败，请稍后重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [delivery, endDate, page, pageSize, startDate, takeLatest, type]);

  useEffect(() => {
    deferInEffect(() => load());
  }, [load]);

  // URL 页码越界时收敛到最后一页
  useEffect(() => {
    if (loading) return;
    if (pagination.totalPages > 0 && page > pagination.totalPages) {
      update({ page: String(pagination.totalPages) }, { replace: true });
    }
  }, [loading, page, pagination.totalPages, update]);

  const activeFilterCount = (type ? 1 : 0) + (delivery ? 1 : 0) + (startDate || endDate ? 1 : 0);

  return (
    <div className="flex flex-col gap-4">
      <ListToolbar
        heading={<AdminHubTabs section="audit" />}
        activeCount={activeFilterCount}
        onClear={() => update({ type: null, delivery: null, startDate: null, endDate: null })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {generatedAt && (
              <span className="text-xs tabular-nums text-ink-muted">
                更新于 {formatDateTime(generatedAt)}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load()}
              loading={loading}
              leftIcon={<RefreshCw className="h-4 w-4" />}
            >
              刷新
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link href="/admin/audit-logs?action=admin_alert_sent&actorType=ALL">
                查看审计明细
              </Link>
            </Button>
          </div>
        }
      >
        <div className="w-full md:w-44">
          <Select
            aria-label="按通知类型筛选"
            size="sm"
            options={TYPE_OPTIONS}
            value={type}
            onChange={(event) => update({ type: event.target.value })}
          />
        </div>
        <div className="w-full md:w-44">
          <Select
            aria-label="按投递状态筛选"
            size="sm"
            options={DELIVERY_OPTIONS}
            value={delivery}
            onChange={(event) => update({ delivery: event.target.value })}
          />
        </div>
        <DateRangeFilter
          from={startDate}
          to={endDate}
          onChange={(next) => update({ startDate: next.from || null, endDate: next.to || null })}
        />
      </ListToolbar>

      {loading ? (
        <AlertsSkeleton />
      ) : error ? (
        <ErrorState
          title="加载告警历史失败"
          description={error}
          action={
            <Button size="sm" variant="outline" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <Empty
          icon={<Bell className="h-8 w-8 text-ink-muted" />}
          title="暂无通知发送记录"
          description={
            activeFilterCount > 0
              ? "当前筛选条件下没有记录，可清除筛选后查看全部。"
              : "新的企业微信通知发送后会显示在这里。"
          }
          className="py-12"
        />
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const meta = [
              formatDateTime(item.createdAt),
              item.type ? (TYPE_LABELS[item.type] ?? item.type) : null,
              item.ruleKey,
              item.eventKey && item.eventKey !== item.ruleKey ? item.eventKey : null,
            ].filter(Boolean);
            return (
              <PanelCard key={item.id} padding="sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{item.title}</p>
                    <p className="mt-0.5 text-xs text-ink-muted">{meta.join(" · ")}</p>
                  </div>
                  <DeliveryBadge delivery={item.delivery} />
                </div>
                {item.lines.length > 0 && (
                  <div className="mt-3 whitespace-pre-wrap rounded-control bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-ink-secondary">
                    {item.lines.join("\n")}
                  </div>
                )}
                {item.linesRestricted && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-muted">
                    <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    通知明细包含敏感信息，仅对具备审计敏感权限的管理员可见。
                  </p>
                )}
                {item.detailTruncated && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-muted">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    通知明细在写入审计时已超过存储上限，仅保留部分内容。
                  </p>
                )}
                {item.ruleKey && (
                  <div className="mt-2 flex justify-end">
                    <Link
                      href={`/admin/audit-logs?action=admin_alert_sent&actorType=ALL&targetId=${encodeURIComponent(
                        item.ruleKey
                      )}`}
                      className="text-xs font-medium text-brand-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40"
                    >
                      查看相关审计明细
                    </Link>
                  </div>
                )}
              </PanelCard>
            );
          })}
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <Pagination
          page={pagination.page}
          pageSize={pagination.pageSize}
          total={pagination.total}
          onChange={(next) => update({ page: String(next) })}
          onPageSizeChange={(next) => update({ pageSize: String(next), page: null })}
        />
      )}
    </div>
  );
}
