"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bell, RefreshCw } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/admin/PageHeader";
import { PageStack } from "@/components/admin";
import { PanelCard } from "@/components/admin/PanelCard";
import { Alert } from "@/components/admin/Alert";
import { Empty } from "@/components/ui/Empty";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { AUDIT_ACTION_LABELS } from "@/lib/audit-labels";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { deferInEffect } from "@/hooks/deferInEffect";

interface AlertAuditItem {
  id: string;
  action: string;
  targetId?: string | null;
  detail?: unknown;
  createdAt: string;
}

interface AlertDetail {
  title?: string;
  type?: string;
  ruleKey?: string | null;
  lines?: string[];
  delivery?: "sent" | "queued" | "failed" | "suppressed";
  eventKey?: string;
}

const TYPE_LABELS: Record<string, string> = {
  admin: "管理群",
  ops: "运营群",
  contact: "留言",
  job: "招聘",
  points: "积分",
  redemption: "兑换",
};

function readDetail(item: AlertAuditItem): AlertDetail {
  if (!item.detail || typeof item.detail !== "object") return {};
  const detail = item.detail as Record<string, unknown>;
  return {
    title: typeof detail.title === "string" ? detail.title : undefined,
    type: typeof detail.type === "string" ? detail.type : undefined,
    ruleKey: typeof detail.ruleKey === "string" ? detail.ruleKey : null,
    lines: Array.isArray(detail.lines)
      ? detail.lines.filter((line): line is string => typeof line === "string")
      : undefined,
    delivery:
      detail.delivery === "sent" ||
      detail.delivery === "queued" ||
      detail.delivery === "failed" ||
      detail.delivery === "suppressed"
        ? detail.delivery
        : undefined,
    eventKey: typeof detail.eventKey === "string" ? detail.eventKey : undefined,
  };
}

function DeliveryBadge({ delivery }: { delivery?: AlertDetail["delivery"] }) {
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

export default function AdminAlertsPage() {
  const takeLatest = useLatestRequest();
  const [items, setItems] = useState<AlertAuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const data = await apiGet<AlertAuditItem[]>("/api/admin/audit-logs", {
        action: "admin_alert_sent",
        limit: 50,
      });
      if (!isLatest()) return;
      setItems(Array.isArray(data) ? data : []);
    } catch (err) {
      if (!isLatest()) return;
      setItems([]);
      setError(err instanceof ApiError ? err.message : "加载告警历史失败，请稍后重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [takeLatest]);

  useEffect(() => {
    deferInEffect(() => load());
  }, [load]);

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="告警历史"
        description="站内告警触发记录；与现有企业微信通知同步留痕"
        actions={
          <>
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
              <a href="/admin/audit-logs?action=admin_alert_sent">查看审计明细</a>
            </Button>
          </>
        }
      />

      <Alert tone="info" density="sm" icon={null} role="status">
        历史记录来自审计日志；当前未处理异常仍以仪表盘「系统告警」为准。
      </Alert>

      {loading ? (
        <AlertsSkeleton />
      ) : error ? (
        <Alert
          tone="warning"
          density="md"
          icon={null}
          role="status"
          bodyClassName="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning-fg" />
            <div>
              <p className="text-sm font-medium text-ink">加载告警历史失败</p>
              <p className="mt-0.5 text-xs text-ink-muted">{error}</p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => void load()}>
            重试
          </Button>
        </Alert>
      ) : items.length === 0 ? (
        <Empty
          icon={<Bell className="h-8 w-8 text-ink-muted" />}
          title="暂无告警历史"
          description="新的管理端告警发送后会显示在这里。"
          className="py-12"
        />
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const detail = readDetail(item);
            const title = detail.title ?? AUDIT_ACTION_LABELS[item.action] ?? "管理端告警";
            return (
              <PanelCard key={item.id} padding="sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{title}</p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {formatDateTime(item.createdAt)}
                      {detail.type ? ` · ${TYPE_LABELS[detail.type] ?? detail.type}` : ""}
                      {detail.ruleKey ? ` · ${detail.ruleKey}` : ""}
                    </p>
                  </div>
                  <DeliveryBadge delivery={detail.delivery} />
                </div>
                {detail.lines && detail.lines.length > 0 && (
                  <div className="mt-3 whitespace-pre-wrap rounded-control bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-ink-secondary">
                    {detail.lines.join("\n")}
                  </div>
                )}
              </PanelCard>
            );
          })}
        </div>
      )}
    </PageStack>
  );
}
