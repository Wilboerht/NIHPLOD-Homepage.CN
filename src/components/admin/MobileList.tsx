import { Skeleton } from "@/components/ui/Skeleton";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface MobileListProps {
  loading?: boolean;
  /** 加载失败时展示；仅在 error 有值且非 loading 时渲染 */
  error?: ReactNode;
  /** 空数据时展示；仅在 isEmpty 为 true 时渲染 */
  empty?: ReactNode;
  /**
   * 是否为空数据。调用方必须显式传入，不能只传 empty 文案，
   * 否则有数据时也会被空态短路（历史 bug）。
   */
  isEmpty?: boolean;
  skeletonCount?: number;
  className?: string;
  children?: ReactNode;
}

export function MobileList({
  loading = false,
  error,
  empty,
  isEmpty = false,
  skeletonCount = 3,
  className,
  children,
}: MobileListProps) {
  if (loading) {
    return (
      <div className={cn("space-y-2 md:hidden", className)}>
        {Array.from({ length: skeletonCount }).map((_, index) => (
          <Skeleton key={index} className="h-28 rounded-card bg-surface-muted" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div
        className={cn(
          "rounded-card border border-line bg-surface px-4 py-10 text-center text-sm text-ink-muted md:hidden",
          className
        )}
      >
        {error}
      </div>
    );
  }

  if (isEmpty) {
    return (
      <div
        className={cn(
          "rounded-card border border-line bg-surface px-4 py-10 text-center text-sm text-ink-muted md:hidden",
          className
        )}
      >
        {empty ?? "暂无数据"}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "divide-y divide-line overflow-visible rounded-card border border-line bg-surface md:hidden",
        className
      )}
    >
      {children}
    </div>
  );
}

export function MobileListCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("p-4", className)}>{children}</div>;
}
