"use client";

import { type ReactNode } from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

interface AdminTooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  sideOffset?: number;
}

/**
 * 管理端 Tooltip：Radix 内核，负责碰撞翻转、键盘/触屏行为与动画。
 * C 端继续使用既有 @/components/ui/Tooltip，保证零影响。
 */
export function AdminTooltip({
  content,
  children,
  side = "top",
  align = "center",
  className,
  sideOffset = 6,
}: AdminTooltipProps) {
  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            align={align}
            sideOffset={sideOffset}
            className={cn(
              "z-tooltip max-w-xs rounded-surface bg-ink px-2.5 py-1.5 text-xs font-medium text-surface shadow-popover",
              className
            )}
          >
            {content}
            <TooltipPrimitive.Arrow className="fill-ink" width={10} height={5} />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
