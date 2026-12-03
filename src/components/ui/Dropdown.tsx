"use client";

/**
 * Dropdown 下拉菜单组件
 *
 * 支持键盘导航：↑↓ 移动、Enter/Space 选择、Esc 关闭、Tab 关闭。
 * 点击外部自动关闭。
 *
 * @example
 * ```tsx
 * <Dropdown
 *   trigger={<span className="...">更多操作</span>}
 *   items={[
 *     { label: "编辑", onClick: () => {} },
 *     { label: "删除", danger: true, onClick: () => {} },
 *   ]}
 * />
 * ```
 */
import { ReactNode, useEffect, useRef, useState, useCallback } from "react";
import { cn } from "@/lib/utils";

export interface DropdownItem {
  label?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  /** 分隔线；传 label 时渲染为菜单头部信息块 + 分隔线 */
  divider?: boolean;
}

interface DropdownProps {
  trigger: ReactNode;
  items: DropdownItem[];
  align?: "start" | "end";
  className?: string;
}

/**
 * 下拉菜单（含键盘导航）
 */
export function Dropdown({ trigger, items, align = "end", className }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 可用的菜单项索引（排除 disabled）
  const enabledIndices = items
    .map((item, i) => (item.disabled || item.divider ? -1 : i))
    .filter((i) => i !== -1);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  // 打开时移动焦点到第一个可用菜单项（roving focus；activeIndex 已在打开事件中设置）
  useEffect(() => {
    if (open) {
      const firstEl = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      firstEl?.focus();
    }
  }, [open]);

  // 键盘导航
  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
      // 打开时在事件回调中设置初始焦点索引（避免 effect 内 setState）
      setActiveIndex(enabledIndices[0] ?? -1);
    }
  };

  const focusItemByIndex = (itemIndex: number) => {
    const nodes = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    const target = Array.from(nodes ?? []).find(
      (node) => Number(node.dataset.itemIndex) === itemIndex
    );
    target?.focus();
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const next = enabledIndices[Math.min(pos + 1, enabledIndices.length - 1)];
      if (next !== undefined) {
        setActiveIndex(next);
        focusItemByIndex(next);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const pos = enabledIndices.indexOf(activeIndex);
      const prev = enabledIndices[Math.max(pos - 1, 0)];
      if (prev !== undefined) {
        setActiveIndex(prev);
        focusItemByIndex(prev);
      }
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  const handleItemClick = useCallback((item: DropdownItem) => {
    if (item.disabled) return;
    item.onClick?.();
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  return (
    <div ref={containerRef} className={cn("relative inline-block", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
            setActiveIndex(-1);
          } else {
            setOpen(true);
            // 打开时在事件回调中设置初始焦点索引（避免 effect 内 setState）
            setActiveIndex(enabledIndices[0] ?? -1);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
      >
        {trigger}
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          onKeyDown={handleMenuKeyDown}
          className={cn(
            "absolute z-dropdown mt-1 min-w-[160px] overflow-hidden rounded-surface border border-line bg-white py-1 shadow-popover",
            align === "end" ? "right-0" : "left-0"
          )}
        >
          {items.map((item, index) =>
            item.divider ? (
              <div key={`divider-${index}`}>
                {/* divider 带 label 时渲染为菜单头部信息块 */}
                {item.label !== undefined && item.label !== null && (
                  <div className="px-3 py-2 text-xs text-ink-muted">{item.label}</div>
                )}
                <div role="separator" className="my-1 border-t border-line" />
              </div>
            ) : (
              <button
                key={index}
                type="button"
                role="menuitem"
                data-item-index={index}
                disabled={item.disabled}
                onClick={() => handleItemClick(item)}
                onMouseEnter={() => setActiveIndex(index)}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors sm:h-8 sm:min-h-0 sm:py-0",
                  activeIndex === index && "bg-surface-hover",
                  item.danger
                    ? "text-status-danger-fg hover:bg-status-danger-soft"
                    : "text-brand-charcoal/80 hover:bg-surface-hover",
                  item.disabled && "cursor-not-allowed opacity-40"
                )}
              >
                {item.icon}
                {item.label}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}
