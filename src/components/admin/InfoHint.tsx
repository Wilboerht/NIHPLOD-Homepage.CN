"use client";

import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { AdminTooltip } from "./AdminTooltip";
import { cn } from "@/lib/utils";

interface InfoHintProps {
  content: ReactNode;
  className?: string;
}

/** 字段说明：悬浮/聚焦显示，减少表单常驻提示文字 */
export function InfoHint({ content, className }: InfoHintProps) {
  return (
    <AdminTooltip content={content}>
      <span
        tabIndex={0}
        role="img"
        aria-label="查看字段说明"
        className={cn(
          "inline-flex cursor-help align-middle text-ink-muted transition-colors hover:text-ink focus-visible:text-ink focus-visible:outline-none",
          className
        )}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </AdminTooltip>
  );
}
