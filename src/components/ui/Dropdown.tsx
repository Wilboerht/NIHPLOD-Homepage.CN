"use client";

/**
 * Dropdown 下拉菜单组件
 *
 * Radix 内核：碰撞翻转、类型头、方向键/Home/End、Esc、焦点还原均由原语处理。
 * API 与旧版保持一致，admin 页面无需改动调用方式。
 */
import { ReactNode } from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export interface DropdownItem {
  label?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  /** 分隔线；传 label 时渲染为菜单头部信息块 + 分隔线 */
  divider?: boolean;
  /** 追加到条目上的样式（如行内次要操作的 flex-none / text-xs） */
  className?: string;
}

/** 菜单条目：普通条目，或同一行并排的条目组（如站点前台 + 管理端） */
export type DropdownEntry = DropdownItem | { row: DropdownItem[] };

function renderItem(item: DropdownItem, key: string, rowClassName?: string) {
  return (
    <DropdownMenuPrimitive.Item
      key={key}
      disabled={item.disabled}
      onSelect={() => item.onClick?.()}
      className={cn(
        "flex min-h-10 cursor-default select-none items-center gap-2 rounded-control px-2 py-2 text-sm outline-none",
        "focus:bg-surface-subtle data-[disabled]:pointer-events-none data-[disabled]:opacity-40",
        item.danger
          ? "text-status-danger-fg focus:bg-status-danger-soft focus:text-status-danger-strong"
          : "text-ink focus:bg-surface-subtle",
        rowClassName,
        item.className
      )}
    >
      {item.icon && <span className="shrink-0 [&_svg]:h-4 [&_svg]:w-4">{item.icon}</span>}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </DropdownMenuPrimitive.Item>
  );
}

interface DropdownProps {
  trigger: ReactNode;
  items: DropdownEntry[];
  align?: "start" | "end";
  /** 菜单展开方向；侧边栏底部使用 top */
  side?: "bottom" | "top";
  /** 触发器可访问名称；触发器内含图标/多行文本时建议传入 */
  triggerAriaLabel?: string;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  menuAriaLabel?: string;
}

export function Dropdown({
  trigger,
  items,
  align = "end",
  side = "bottom",
  triggerAriaLabel,
  className,
  triggerClassName,
  menuClassName,
  menuAriaLabel,
}: DropdownProps) {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          aria-label={triggerAriaLabel}
          className={cn(
            "inline-flex rounded-control outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2",
            triggerClassName
          )}
        >
          {trigger}
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          side={side}
          align={align}
          sideOffset={4}
          aria-label={menuAriaLabel}
          className={cn(
            "z-popover min-w-[180px] overflow-hidden rounded-surface bg-surface p-1 text-ink shadow-popover outline-none ring-1 ring-line",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
            "data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2",
            className,
            menuClassName
          )}
        >
          {items.map((item, index) =>
            "row" in item ? (
              <div key={`row-${index}`} className="flex gap-1">
                {item.row.map((cell, cellIndex) =>
                  renderItem(cell, `${index}-${cellIndex}`, "min-w-0 flex-1")
                )}
              </div>
            ) : item.divider ? (
              <div key={`divider-${index}`}>
                {item.label !== undefined && item.label !== null && (
                  <DropdownMenuPrimitive.Label className="px-2 py-1.5 text-xs text-ink-muted">
                    {item.label}
                  </DropdownMenuPrimitive.Label>
                )}
                <DropdownMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-line" />
              </div>
            ) : (
              renderItem(item, String(index))
            )
          )}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
