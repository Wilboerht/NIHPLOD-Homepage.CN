"use client";

import { Badge } from "@/components/ui/Badge";
import type { AdminDistribution } from "@/lib/admin-stats-data";
import { PanelCard } from "../PanelCard";
import { HorizontalBarChart } from "./HorizontalBarChart";

export function DistributionCard({ distribution }: { distribution: AdminDistribution }) {
  return (
    <PanelCard
      title={distribution.title}
      description={distribution.description}
      action={
        <Badge variant="secondary" title={`共 ${distribution.total} 条记录`}>
          共 {distribution.total.toLocaleString("zh-CN")}
        </Badge>
      }
      className="h-full"
      descriptionClassName={distribution.description ? "min-h-10" : undefined}
      headerClassName="flex-nowrap"
    >
      {distribution.items.length === 0 ? (
        <p className="py-6 text-sm text-ink-muted">暂无可统计的数据。</p>
      ) : (
        <HorizontalBarChart
          items={distribution.items}
          total={distribution.total}
          ariaLabel={distribution.title}
        />
      )}
    </PanelCard>
  );
}
