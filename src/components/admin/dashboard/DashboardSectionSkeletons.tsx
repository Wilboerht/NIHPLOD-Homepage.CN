import { Skeleton } from "@/components/ui/Skeleton";
import { PanelCard } from "../PanelCard";

export function DashboardHeaderSkeleton() {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4" aria-busy="true">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <Skeleton className="h-8 w-64 max-w-full" />
    </div>
  );
}

export function DashboardOverviewSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <PanelCard padding="sm">
        <div className="flex items-center gap-3">
          <Skeleton className="h-8 w-8 rounded-control" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      </PanelCard>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="rounded-card bg-surface p-3 ring-1 ring-line">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-3 h-8 w-24" />
            <Skeleton className="mt-2 h-3 w-28" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardDistributionsSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-3" aria-busy="true">
      {Array.from({ length: 3 }).map((_, index) => (
        <PanelCard key={index} padding="sm" className="h-full">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-2 h-3 w-48 max-w-full" />
          <Skeleton className="mt-4 h-[220px] w-full rounded-control" />
        </PanelCard>
      ))}
    </div>
  );
}

export function DashboardTrendSkeleton() {
  return (
    <PanelCard padding="sm">
      <div aria-busy="true">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-2 h-3 w-64 max-w-full" />
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[152px] w-full rounded-control" />
          ))}
        </div>
      </div>
    </PanelCard>
  );
}

export function DashboardActivitySkeleton() {
  return (
    <PanelCard title="用户与操作日历">
      <div aria-busy="true">
        <Skeleton className="h-44 w-full rounded-control" />
      </div>
    </PanelCard>
  );
}

export function DashboardCardsSkeleton({ count = 2 }: { count?: number }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2" aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <PanelCard key={index} padding="sm">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-2 h-3 w-48 max-w-full" />
          <Skeleton className="mt-4 h-24 w-full rounded-control" />
        </PanelCard>
      ))}
    </div>
  );
}
