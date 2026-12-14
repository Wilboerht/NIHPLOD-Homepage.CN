"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { deferInEffect } from "@/hooks/deferInEffect";
import { ArrowLeft, BarChart3, MessageCircle, Star, Users } from "lucide-react";
import { PageHeader } from "@/components/admin/PageHeader";
import { PageStack, PanelCard, RequirePermission } from "@/components/admin";
import { Button } from "@/components/ui/Button";
import { Empty } from "@/components/ui/Empty";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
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

function KpiContent() {
  const router = useRouter();
  const [days, setDays] = useState(7);
  const [data, setData] = useState<KpiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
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
  }, [days]);

  useEffect(() => {
    deferInEffect(load);
  }, [load]);

  const maxCsat = Math.max(1, ...(data?.csatDistribution.map((item) => item.count) ?? [1]));
  const csatMap = new Map((data?.csatDistribution ?? []).map((item) => [item.rating, item.count]));

  return (
    <PageStack>
      <PageHeader
        title="客服数据看板"
        description="人工回复、关闭量、积压与满意度（CSAT）统计；数据按 UTC+8 自然日计算。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push("/admin/customer-service")}
            >
              <ArrowLeft className="mr-1 h-4 w-4" />
              返回工作台
            </Button>
            <Select
              aria-label="统计周期"
              size="sm"
              value={String(days)}
              onChange={(event) => setDays(Number(event.target.value))}
              options={[
                { value: "1", label: "今日" },
                { value: "7", label: "近 7 天" },
                { value: "30", label: "近 30 天" },
                { value: "90", label: "近 90 天" },
              ]}
              className="h-8 w-28"
            />
          </div>
        }
      />

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-24 rounded-card" />
          ))}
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
              value={
                data.totals.csatAvg === null
                  ? "—"
                  : `${data.totals.csatAvg.toFixed(2)} / 5`
              }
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
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-muted">
                        <th className="pb-2 font-medium">客服</th>
                        <th className="pb-2 text-right font-medium">回复</th>
                        <th className="pb-2 text-right font-medium">关闭</th>
                        <th className="pb-2 text-right font-medium">CSAT</th>
                        <th className="pb-2 text-right font-medium">评价数</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.perAgent.map((agent) => (
                        <tr key={agent.adminId} className="border-b border-line-subtle last:border-0">
                          <td className="py-2.5 pr-3 font-medium text-ink">{agent.adminName}</td>
                          <td className="py-2.5 text-right tabular-nums text-ink">
                            {fmt(agent.replies)}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-ink-muted">
                            {fmt(agent.closed)}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-ink-muted">
                            {agent.csatAvg === null ? "—" : agent.csatAvg.toFixed(2)}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-ink-muted">
                            {fmt(agent.csatCount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </PanelCard>
          </div>
        </>
      )}
    </PageStack>
  );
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

export default function CustomerServiceKpiPage() {
  return (
    <RequirePermission permission="support:conversations:read">
      <KpiContent />
    </RequirePermission>
  );
}
