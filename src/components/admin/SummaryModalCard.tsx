"use client";

import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { PanelCard } from "./PanelCard";

type SummaryModalCardSize = "sm" | "md" | "lg" | "xl" | "full";

interface SummaryModalCardProps {
  /** 卡片标题，可包含图标或状态徽标 */
  title: ReactNode;
  /** 首屏摘要 */
  summary?: ReactNode;
  /** 弹窗标题，同时用于「查看详情」的无障碍名称 */
  modalTitle: string;
  modalDescription?: string;
  modalSize?: SummaryModalCardSize;
  actionLabel?: string;
  className?: string;
  /** 弹窗内容；函数形式可获得 close()，用于关闭弹窗后再触发外部操作 */
  children: ReactNode | ((helpers: { close: () => void }) => ReactNode);
}

/**
 * 摘要卡 + 详情弹窗：首屏只展示一行摘要，完整内容点击「查看详情」在模态框中查看。
 */
export function SummaryModalCard({
  title,
  summary,
  modalTitle,
  modalDescription,
  modalSize = "md",
  actionLabel = "查看详情",
  className,
  children,
}: SummaryModalCardProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <PanelCard
        title={title}
        description={typeof summary === "string" ? <span title={summary}>{summary}</span> : summary}
        descriptionClassName="line-clamp-1 text-xs"
        action={
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-label={`查看 ${modalTitle} 详情`}
          >
            {actionLabel}
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        }
        padding="sm"
        headerClassName="mb-0 flex-nowrap"
        className={className}
      >
        {null}
      </PanelCard>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={modalTitle}
        description={modalDescription}
        size={modalSize}
      >
        {typeof children === "function" ? children({ close: () => setOpen(false) }) : children}
      </Modal>
    </>
  );
}
