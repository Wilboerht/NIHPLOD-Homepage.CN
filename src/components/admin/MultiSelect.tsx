"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { cn } from "@/lib/utils";

export interface MultiSelectOption {
  value: string;
  label: string;
  count?: number;
  disabled?: boolean;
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
}

/**
 * 管理端多选筛选：搜索、全选、清除、计数，URL 状态由调用方维护。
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
}: MultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = useMemo(() => new Set(value), [value]);
  const query = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return options;
    return options.filter((item) => item.label.toLowerCase().includes(query));
  }, [options, query]);
  const selectedLabels = options
    .filter((item) => selected.has(item.value))
    .map((item) => item.label);
  const summary =
    selectedLabels.length === 0
      ? placeholder
      : selectedLabels.length <= 2
        ? selectedLabels.join("、")
        : `已选 ${selectedLabels.length} 项`;

  const toggle = (item: string) => {
    const next = new Set(value);
    if (next.has(item)) next.delete(item);
    else next.add(item);
    onChange([...next]);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}：${summary}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-2.5 text-sm text-ink transition-colors",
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
              onChange={(event) => setSearch(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={`搜索${label}`}
              className="h-8 w-full rounded-control border border-line-strong bg-surface pl-8 pr-2 text-sm focus:border-brand-primary focus:outline-none focus:ring-[length:var(--focus-ring-width,2px)] focus:ring-brand-primary/20"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() =>
                onChange(Array.from(new Set([...value, ...filtered.map((item) => item.value)])))
              }
              className="rounded-control px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink"
            >
              全选
            </button>
            <button
              type="button"
              onClick={() => onChange([])}
              className="rounded-control px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-subtle hover:text-ink"
            >
              清除
            </button>
          </div>
        </div>
        <div
          role="listbox"
          aria-label={label}
          aria-multiselectable="true"
          className="max-h-64 overflow-auto p-1"
        >
          {filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-ink-muted">{emptyText}</p>
          ) : (
            filtered.map((item) => {
              const active = selected.has(item.value);
              return (
                <button
                  key={item.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={item.disabled}
                  onClick={() => toggle(item.value)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm outline-none transition-colors",
                    "hover:bg-surface-subtle focus-visible:bg-surface-subtle",
                    item.disabled && "cursor-not-allowed opacity-50"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                      active
                        ? "border-brand-primary bg-brand-primary text-white"
                        : "border-line-strong bg-surface"
                    )}
                  >
                    {active && <Check className="h-3 w-3" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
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
