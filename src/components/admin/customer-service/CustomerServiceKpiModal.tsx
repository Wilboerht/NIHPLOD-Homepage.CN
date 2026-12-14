"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3, MessageCircle, RefreshCw, Star, Users } from "lucide-react";
import { Empty, PanelCard, StaticTable } from "@/components/admin";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { deferInEffect } from "@/hooks/deferInEffect";
import { apiGet } from "@/lib/api-client";

interface KpiResponse {
  range: { days: number; start: string; end: string };
  totals: {
    conversations: number;
    closed: number;
    handoffPending: number;
    activeUnread: number;
    adminReplies: number;
    csatCount: number;
    csatAvg: number | null;
  };
  csatDistribution: { rating: number; count: number }[];
  perAgent: {
    adminId: string;
    adminName: string;
    replies: number;
    closed: number;
    csatCount: number;
    csatAvg: number | null;
  }[];
}

function fmt(value: number): string {
  return new Intl.NumberFormat("zh-CN").format(value);
}

function MetricCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <PanelCard padding="sm">
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <span className="inline-flex h-6 w-6 items-center justify-center rounded-control bg-surface-muted text-ink-muted">
          {icon}
        </span>
        {label}
      </div>
      <div className="mt-3 text-2xl font-semibold tabular-nums text-ink">{value}</div>
      <div className="mt-1 text-xs text-ink-muted">{hint}</div>
    </PanelCard>
  );
}

export function CustomerServiceKpiModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<KpiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setFailed(false);
    try {
      const response = await apiGet<KpiResponse>("/api/admin/customer-service/kpi", { days });
      setData(response);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [days, open]);

  useEffect(() => {
    if (!open) return;
    deferInEffect(load);
  }, [load, open]);

  const maxCsat = Math.max(1, ...(data?.csatDistribution.map((item) => item.count) ?? [1]));
  const csatMap = new Map((data?.csatDistribution ?? []).map((item) => [item.rating, item.count]));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="客服数据"
      description="人工回复、关闭量、积压与满意度（CSAT）；数据按 UTC+8 自然日计算。"
      size="full"
      mobileFullScreen
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-ink-muted">统计周期</span>
          <div className="flex items-center gap-2">
            <div className="w-28 shrink-0">
              <Select
                aria-label="统计周期"
                value={String(days)}
                onChange={(event) => setDays(Number(event.target.value))}
                options={[
                  { value: "1", label: "今日" },
                  { value: "7", label: "近 7 天" },
                  { value: "30", label: "近 30 天" },
                  { value: "90", label: "近 90 天" },
                ]}
                className="h-8 w-full"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              loading={loading}
              onClick={() => void load()}
            >
              刷新
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-24 rounded-card" />
              ))}
            </div>
            <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
              <Skeleton className="h-56 rounded-card" />
              <Skeleton className="h-56 rounded-card" />
            </div>
          </div>
        ) : failed || !data ? (
          <Empty
            title="统计数据加载失败"
            description="请稍后重试。"
            action={
              <Button variant="outline" onClick={() => void load()}>
                重新加载
              </Button>
            }
          />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard
                icon={<MessageCircle className="h-4 w-4" />}
                label="新增会话"
                value={fmt(data.totals.conversations)}
                hint={`近 ${data.range.days} 天`}
              />
              <MetricCard
                icon={<BarChart3 className="h-4 w-4" />}
                label="人工回复"
                value={fmt(data.totals.adminReplies)}
                hint={`关闭 ${fmt(data.totals.closed)} 个会话`}
              />
              <MetricCard
                icon={<Users className="h-4 w-4" />}
                label="待人工 / 已接待未读"
                value={`${fmt(data.totals.handoffPending)} / ${fmt(data.totals.activeUnread)}`}
                hint="当前实时积压"
              />
              <MetricCard
                icon={<Star className="h-4 w-4" />}
                label="CSAT 满意度"
                value={data.totals.csatAvg === null ? "—" : `${data.totals.csatAvg.toFixed(2)} / 5`}
                hint={`${fmt(data.totals.csatCount)} 条评价`}
              />
            </div>

            <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
              <PanelCard title="满意度分布" description="1-5 分评价数量">
                {data.csatDistribution.length === 0 ? (
                  <p className="py-8 text-center text-sm text-ink-muted">当前周期暂无评价</p>
                ) : (
                  <div className="space-y-3">
                    {[5, 4, 3, 2, 1].map((rating) => {
                      const count = csatMap.get(rating) ?? 0;
                      return (
                        <div key={rating} className="flex items-center gap-2">
                          <span className="w-8 shrink-0 text-xs text-ink-muted">{rating} 分</span>
                          <div className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-muted">
                            <div
                              className="h-full rounded-full bg-brand-primary"
                              style={{ width: `${Math.round((count / maxCsat) * 100)}%` }}
                            />
                          </div>
                          <span className="w-10 shrink-0 text-right text-xs tabular-nums text-ink-muted">
                            {fmt(count)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </PanelCard>

              <PanelCard title="客服明细" description="按人工回复量排序">
                {data.perAgent.length === 0 ? (
                  <p className="py-8 text-center text-sm text-ink-muted">当前周期暂无人工回复</p>
                ) : (
                  <StaticTable ariaLabel="客服明细" minWidth="560px">
                    <thead>
                      <tr>
                        <th className="text-left">客服</th>
                        <th className="text-right">回复</th>
                        <th className="text-right">关闭</th>
                        <th className="text-right">CSAT</th>
                        <th className="text-right">评价数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.perAgent.map((agent) => (
                        <tr key={agent.adminId}>
                          <td className="pr-3 font-medium text-ink">{agent.adminName}</td>
                          <td className="pr-3 text-right tabular-nums text-ink">
                            {fmt(agent.replies)}
                          </td>
                          <td className="pr-3 text-right tabular-nums text-ink-muted">
                            {fmt(agent.closed)}
                          </td>
                          <td className="pr-3 text-right tabular-nums text-ink-muted">
                            {agent.csatAvg === null ? "—" : agent.csatAvg.toFixed(2)}
                          </td>
                          <td className="pr-3 text-right tabular-nums text-ink-muted">
                            {fmt(agent.csatCount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </StaticTable>
                )}
              </PanelCard>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
