"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { cn } from "@/lib/utils";

export interface SearchableSelectOption {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
  pinned?: boolean;
}

interface SearchableSelectProps {
  label: string;
  options: SearchableSelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  disabled?: boolean;
}

function matches(option: SearchableSelectOption, query: string) {
  return [option.label, option.description ?? "", ...(option.keywords ?? [])].some((text) =>
    text.toLowerCase().includes(query)
  );
}

/**
 * 管理端单选搜索选择器：适合轮次、用户、岗位等长列表。
 */
export function SearchableSelect({
  label,
  options,
  value,
  onChange,
  placeholder = "请选择",
  searchPlaceholder = "搜索…",
  emptyText = "没有匹配项",
  className,
  disabled = false,
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = options.find((item) => item.value === value) ?? null;
  const query = search.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!query) return options;
    const matched = options.filter((item) => matches(item, query));
    const pinned = options.filter((item) => item.pinned && !matches(item, query));
    return [...matched, ...pinned];
  }, [options, query]);

  const select = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}：${selected?.label ?? placeholder}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={
            selected
              ? `${selected.label}${selected.description ? ` · ${selected.description}` : ""}`
              : placeholder
          }
          className={cn(
            "flex h-8 w-full items-center justify-between gap-2 rounded-control border border-line-strong bg-surface px-2.5 text-sm text-ink transition-colors",
            "hover:border-brand-charcoal/30 focus-visible:border-brand-primary focus-visible:outline-none focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/20",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
        >
          <span className={cn("min-w-0 truncate text-left", !selected && "text-ink-muted")}>
            {selected?.label ?? placeholder}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <div className="border-b border-line p-2">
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
        </div>
        <div role="listbox" aria-label={label} className="max-h-64 overflow-auto p-1">
          {filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-sm text-ink-muted">{emptyText}</p>
          ) : (
            filtered.map((item) => (
              <button
                key={item.value}
                type="button"
                role="option"
                aria-selected={item.value === value}
                onClick={() => select(item.value)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm outline-none transition-colors",
                  "hover:bg-surface-subtle focus-visible:bg-surface-subtle",
                  item.value === value && "bg-surface-subtle"
                )}
              >
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.description && (
                  <span className="shrink-0 text-xs text-ink-muted">{item.description}</span>
                )}
                {item.value === value && (
                  <Check className="h-4 w-4 shrink-0 text-brand-primary" aria-hidden="true" />
                )}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
