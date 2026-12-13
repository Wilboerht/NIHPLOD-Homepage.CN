import { Skeleton } from "@/components/ui/Skeleton";
import { PanelCard } from "./PanelCard";
import { cn } from "@/lib/utils";

interface BaseSkeletonProps {
  className?: string;
}

/** 页面级骨架：页头 + 内容块，用于列表/详情首屏 */
export function PageSkeleton({ className }: BaseSkeletonProps) {
  return (
    <div className={cn("flex flex-col gap-6", className)} aria-busy="true" aria-live="polite">
      <span className="sr-only">加载中</span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <PanelCard padding="sm">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-9 w-full max-w-md" />
          <div className="flex flex-wrap gap-2">
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-8 w-28" />
          </div>
        </div>
      </PanelCard>
      <PanelCard padding="none">
        <div className="space-y-0 divide-y divide-line">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="flex items-center gap-4 px-4 py-3.5">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      </PanelCard>
    </div>
  );
}

/** KPI 卡片骨架 */
export function StatsSkeleton({ count = 4, className }: BaseSkeletonProps & { count?: number }) {
  return (
    <div className={cn("grid gap-4 sm:grid-cols-2 xl:grid-cols-4", className)} aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <PanelCard key={index} padding="sm">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="mt-3 h-7 w-20" />
          <Skeleton className="mt-2 h-3 w-24" />
        </PanelCard>
      ))}
    </div>
  );
}

/** 卡片列表骨架（移动端列表/消息流/审批流） */
export function CardListSkeleton({ count = 4, className }: BaseSkeletonProps & { count?: number }) {
  return (
    <div className={cn("flex flex-col gap-3", className)} aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <PanelCard key={index} padding="sm">
          <div className="flex items-start gap-3">
            <Skeleton variant="circular" className="h-9 w-9 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        </PanelCard>
      ))}
    </div>
  );
}

/**
 * Sheet 详情抽屉骨架：对齐 Co-data 达人详情（标题条 + 摘要块 + 主内容块）。
 * 抽屉外壳与标题由调用方渲染，这里只负责内容区。
 */
export function SheetDetailSkeleton({ className }: BaseSkeletonProps) {
  return (
    <div className={cn("space-y-3", className)} aria-busy="true" aria-live="polite">
      <span className="sr-only">加载中</span>
      <Skeleton className="h-8 w-1/2" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/** 详情抽屉骨架：摘要区 + 分区导航 + 字段 */
export function DetailSkeleton({
  tabs = 6,
  fields = 8,
  flush = false,
  className,
}: BaseSkeletonProps & { tabs?: number; fields?: number; flush?: boolean }) {
  return (
    <div className={cn("space-y-4", className)} aria-busy="true">
      <div
        className={cn(
          "flex items-start gap-3",
          flush
            ? "-mx-4 -mt-2 border-b border-line bg-surface-subtle px-4 py-3 sm:-mx-5 sm:px-5 sm:py-4"
            : "rounded-control bg-surface-subtle p-4"
        )}
      >
        <Skeleton variant="circular" className="h-12 w-12 shrink-0" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-48" />
          <Skeleton className="h-3 w-40" />
        </div>
      </div>
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="hidden shrink-0 gap-1 overflow-hidden lg:flex lg:w-44 lg:flex-col">
          {Array.from({ length: tabs }).map((_, index) => (
            <Skeleton key={index} className="h-8 w-20 shrink-0 lg:w-full" />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <Skeleton className="h-9 w-full lg:hidden" />
          <Skeleton className="mt-4 h-4 w-24 lg:mt-0" />
          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: fields }).map((_, index) => (
              <div key={index} className="space-y-2">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-4 w-24" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
