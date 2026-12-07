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
      <PanelCard padding="sm">
        <div className="grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {Array.from({ length: 3 }).map((_, index) => (
            <div
              key={index}
              className="space-y-2 px-3 py-3 first:pt-0 last:pb-0 sm:px-4 sm:py-0 sm:first:pl-0 sm:last:pr-0"
            >
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-6 w-24" />
              <Skeleton className="h-3 w-28" />
            </div>
          ))}
        </div>
      </PanelCard>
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
