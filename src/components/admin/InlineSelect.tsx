"use client";

import { type ReactNode, useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { cn } from "@/lib/utils";

export interface InlineSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface InlineSelectProps {
  value: string;
  options: InlineSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  children: ReactNode;
  pending?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * 表格内联状态选择：触发器由调用方传入（通常是 StatusBadge），
 * 弹层负责键盘关闭与焦点还原；服务端冲突/回滚由调用方处理。
 */
export function InlineSelect({
  value,
  options,
  onChange,
  ariaLabel,
  children,
  pending = false,
  disabled = false,
  className,
}: InlineSelectProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || pending}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(
            "group inline-flex max-w-full items-center gap-1 rounded-control px-1 py-0.5 outline-none transition-colors",
            "hover:bg-surface-subtle focus-visible:ring-[length:var(--focus-ring-width,2px)] focus-visible:ring-brand-primary/40",
            "disabled:cursor-not-allowed disabled:opacity-60",
            className
          )}
        >
          {children}
          {pending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-muted" aria-hidden="true" />
          ) : (
            <ChevronDown
              className="h-3.5 w-3.5 text-ink-faint opacity-60 transition-opacity group-hover:opacity-100"
              aria-hidden="true"
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-1">
        <div role="listbox" aria-label={ariaLabel}>
          {options.map((item) => (
            <button
              key={item.value}
              type="button"
              role="option"
              aria-selected={item.value === value}
              disabled={item.disabled}
              onClick={() => {
                if (item.value !== value) onChange(item.value);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm outline-none transition-colors",
                "hover:bg-surface-subtle focus-visible:bg-surface-subtle",
                item.value === value && "bg-surface-subtle",
                item.disabled && "cursor-not-allowed opacity-50"
              )}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.value === value && (
                <Check className="h-4 w-4 shrink-0 text-brand-primary" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
