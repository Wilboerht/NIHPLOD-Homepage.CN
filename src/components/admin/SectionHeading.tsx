import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface SectionHeadingProps {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  level?: 2 | 3;
  size?: "sm" | "md";
  className?: string;
  id?: string;
}

/**
 * 管理端区块标题：统一 14px / 16px 两档，避免页面出现 12px 作为内容区块标题。
 * - 仪表盘/弹窗内子区块用 size="sm"（14px）
 * - 页面级分区用 size="md"（16px）
 */
export function SectionHeading({
  title,
  description,
  action,
  level = 2,
  size = "sm",
  className,
  id,
}: SectionHeadingProps) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-2", className)}>
      <div className="min-w-0">
        <Heading
          id={id}
          className={cn("font-medium text-ink", size === "md" ? "text-base" : "text-sm")}
        >
          {title}
        </Heading>
        {description && <p className="mt-1 text-xs text-ink-muted">{description}</p>}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
