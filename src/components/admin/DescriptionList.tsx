import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface DescriptionListProps {
  columns?: 1 | 2 | 3 | 4;
  density?: "compact" | "default";
  className?: string;
  children: ReactNode;
}

const columnsCls: Record<1 | 2 | 3 | 4, string> = {
  1: "grid-cols-1",
  2: "grid-cols-1 sm:grid-cols-2",
  3: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3",
  4: "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
};

/**
 * 管理端统一信息栅格：替代页面里重复的
 * `rounded-control bg-surface-muted p-3` + `<p>label</p><p>value</p>` 手写结构。
 */
export function DescriptionList({
  columns = 2,
  density = "default",
  className,
  children,
}: DescriptionListProps) {
  return (
    <dl
      className={cn(
        "grid min-w-0 gap-x-6",
        density === "compact" ? "gap-y-3" : "gap-y-4",
        columnsCls[columns],
        className
      )}
    >
      {children}
    </dl>
  );
}

interface DescriptionItemProps {
  label: ReactNode;
  children: ReactNode;
  /** 等宽展示 ID、订单号、密钥等 */
  mono?: boolean;
  /** 跨列：2 = 跨两列，3/4 = 跨整行 */
  span?: 1 | 2 | 3 | 4;
  density?: "compact" | "default";
  className?: string;
  valueClassName?: string;
}

const spanCls: Record<1 | 2 | 3 | 4, string> = {
  1: "",
  2: "sm:col-span-2",
  3: "sm:col-span-2 lg:col-span-3",
  4: "sm:col-span-2 lg:col-span-4",
};

export function DescriptionItem({
  label,
  children,
  mono = false,
  span = 1,
  density = "default",
  className,
  valueClassName,
}: DescriptionItemProps) {
  return (
    <div className={cn("min-w-0", spanCls[span], className)}>
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd
        className={cn(
          "text-sm text-ink",
          density === "compact" ? "mt-0.5" : "mt-1",
          mono && "break-all font-mono text-xs",
          valueClassName
        )}
      >
        {children}
      </dd>
    </div>
  );
}
