"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Lock, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { cn } from "@/lib/utils";

export interface MultiSelectOption {
  value: string;
  label: string;
  count?: number;
  disabled?: boolean;
  /** 固定项：始终选中且不可移除（如表格名称列） */
  locked?: boolean;
}

interface MultiSelectProps {
  label: string;
  options: MultiSelectOption[];
  value: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  disabled?: boolean;
  /** 最多可选数量；达到上限后未选项禁用 */
  maxSelected?: number;
}

/**
 * 管理端多选筛选：搜索、全选、清除、计数，URL 状态由调用方维护。
 * 支持方向键 + Enter、锁定项与读屏 desc 关联。
 */
export function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder,
  searchPlaceholder = "搜索…",
  emptyText = "暂无选项",
  className,
  disabled = false,
  maxSelected,
}: MultiSelectProps) {
  const id = useId();
  const listId = `${id}-listbox`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = useMemo(() => new Set(value), [value]);
  const query = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return options;
    return options.filter((item) => item.label.toLowerCase().includes(query));
  }, [options, query]);
  const active = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
  const selectedLabels = options
    .filter((item) => selected.has(item.value) || item.locked)
    .map((item) => item.label);
  const selectedCount = value.length;
  const atLimit = typeof maxSelected === "number" && selectedCount >= maxSelected;
  const summary =
    selectedCount === 0
      ? placeholder
      : selectedLabels.length === selectedCount && selectedCount <= 2
        ? selectedLabels.join("、")
        : `已选 ${selectedCount} 项${maxSelected ? ` / ${maxSelected}` : ""}`;

  useEffect(() => {
    if (!open || active < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [active, open, filtered.length]);

  const toggle = (option: MultiSelectOption) => {
    if (option.disabled || option.locked) return;
    const next = new Set(value);
    if (selected.has(option.value)) {
      next.delete(option.value);
    } else {
      if (atLimit) return;
      next.add(option.value);
    }
    onChange([...next]);
  };

  const clear = () => {
    const locked = options.filter((item) => item.locked).map((item) => item.value);
    onChange(locked);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSearch("");
          setActiveIndex(0);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}：${summary}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-2.5 text-sm text-ink transition-colors max-sm:min-h-11",
            "hover:border-brand-charcoal/30 focus-visible:border-brand-primary focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/20",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
        >
          <span
            className={cn(
              "min-w-0 truncate text-left",
              selectedLabels.length === 0 && "text-ink-muted"
            )}
          >
            {summary}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <div className="space-y-2 border-b border-line p-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
              aria-hidden="true"
            />
            <input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  if (filtered.length > 0) {
                    setActiveIndex(active < 0 ? 0 : (active + 1) % filtered.length);
                  }
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  if (filtered.length > 0) {
                    setActiveIndex(active <= 0 ? filtered.length - 1 : active - 1);
                  }
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const option = filtered[active];
                  if (option) toggle(option);
                }
              }}
              placeholder={searchPlaceholder}
              aria-label={`搜索${label}`}
              role="combobox"
              aria-expanded
              aria-autocomplete="list"
              aria-controls={filtered.length > 0 ? listId : undefined}
              aria-activedescendant={active >= 0 ? optionId(active) : undefined}
              className="h-8 w-full rounded-control border border-line-strong bg-surface pl-8 pr-2 text-sm focus:border-brand-primary focus:outline-none focus:ring-[length:var(--focus-ring-width,2px)] focus:ring-brand-primary/20 max-sm:h-11"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                const next = new Set(value);
                for (const item of filtered) {
                  if (item.disabled) continue;
                  if (typeof maxSelected === "number" && next.size >= maxSelected) break;
                  next.add(item.value);
                }
                onChange([...next]);
              }}
              className="rounded-control px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink"
            >
              全选
            </button>
            <button
              type="button"
              onClick={clear}
              className="rounded-control px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink"
            >
              清除
            </button>
            {typeof maxSelected === "number" && (
              <span className="ml-auto text-xs tabular-nums text-ink-muted">
                {selectedCount} / {maxSelected}
              </span>
            )}
          </div>
        </div>
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          aria-multiselectable="true"
          className="max-h-64 overflow-auto p-1"
        >
          {filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-ink-muted">{emptyText}</p>
          ) : (
            filtered.map((item, index) => {
              const checked = selected.has(item.value) || item.locked;
              const optionDisabled = item.disabled || (atLimit && !checked);
              return (
                <button
                  key={item.value}
                  id={optionId(index)}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  aria-disabled={optionDisabled || item.locked || undefined}
                  data-index={index}
                  data-active={index === active}
                  onClick={() => toggle(item)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm outline-none transition-colors max-sm:min-h-11",
                    "hover:bg-surface-subtle focus-visible:bg-surface-subtle",
                    index === active && "bg-surface-subtle",
                    optionDisabled && "cursor-not-allowed opacity-50",
                    item.locked && "cursor-default"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                      checked
                        ? "border-brand-primary bg-brand-primary text-white"
                        : "border-line-strong bg-surface"
                    )}
                  >
                    {checked && <Check className="h-3 w-3" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.locked && (
                    <span className="shrink-0 text-ink-muted" title="固定列">
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="sr-only">固定列</span>
                    </span>
                  )}
                  {typeof item.count === "number" && (
                    <span className="shrink-0 text-xs tabular-nums text-ink-muted">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
