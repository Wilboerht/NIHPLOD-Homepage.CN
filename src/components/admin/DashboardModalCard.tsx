"use client";

import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { PanelCard } from "./PanelCard";

type DashboardModalSize = "sm" | "md" | "lg" | "xl" | "full";

interface DashboardModalCardProps {
  title: string;
  icon?: ReactNode;
  /** 卡片上方的摘要说明 */
  summary?: ReactNode;
  /** 首屏可见的摘要内容；完整内容仍放在弹窗中 */
  preview?: ReactNode;
  className?: string;
  modalSize?: DashboardModalSize;
  children: ReactNode;
}

/**
 * 仪表盘数据卡：首屏展示可读摘要，点击「查看详情」打开完整弹窗。
 * 服务端渲染的弹窗内容通过 children 传入，仅弹窗打开时挂载。
 */
export function DashboardModalCard({
  title,
  icon,
  summary,
  preview,
  className,
  modalSize = "lg",
  children,
}: DashboardModalCardProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <PanelCard
        title={
          <span className="flex items-center gap-2">
            {icon}
            {title}
          </span>
        }
        description={summary}
        action={
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-label={`查看 ${title} 详情`}
            className="-mr-1 inline-flex h-8 shrink-0 items-center gap-1 rounded-control px-2 text-xs font-medium text-brand-primary transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2 max-sm:min-h-11"
          >
            查看详情
            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        }
        className={cn("h-full", className)}
        headerClassName={preview ? "mb-0 border-b border-line pb-3" : undefined}
        bodyClassName={preview ? "pt-3" : undefined}
      >
        {preview}
      </PanelCard>

      <Modal open={open} onClose={() => setOpen(false)} title={title} size={modalSize}>
        {children}
      </Modal>
    </>
  );
}
