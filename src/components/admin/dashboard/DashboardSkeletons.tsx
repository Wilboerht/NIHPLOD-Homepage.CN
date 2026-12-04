import { Skeleton } from "@/components/ui/Skeleton";
import { PanelCard } from "../PanelCard";

export function KpiGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="rounded-card bg-surface p-3 ring-1 ring-line">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="mt-3 h-8 w-24" />
          <Skeleton className="mt-2 h-3 w-28" />
        </div>
      ))}
    </div>
  );
}

export function ChartsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3" aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <PanelCard key={index} padding="sm" className="h-full">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-2 h-3 w-full max-w-48" />
          <Skeleton className="mt-4 h-[220px] w-full rounded-control" />
        </PanelCard>
      ))}
    </div>
  );
}

export function ActivitySkeleton() {
  return (
    <PanelCard title="采集与审核日历" description="近一年每日新增与操作；颜色越深表示当天越多。">
      <div aria-busy="true">
        <Skeleton className="h-44 w-full rounded-control" />
      </div>
    </PanelCard>
  );
}
