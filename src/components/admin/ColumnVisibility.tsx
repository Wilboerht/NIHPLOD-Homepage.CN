"use client";

import { Columns3 } from "lucide-react";
import { MultiSelect, type MultiSelectOption } from "./MultiSelect";
import { cn } from "@/lib/utils";

interface ColumnVisibilityProps {
  options: MultiSelectOption[];
  value: Record<string, boolean>;
  onChange: (next: Record<string, boolean>) => void;
  /** 不允许隐藏的列（如名称/序号） */
  lockedKeys?: string[];
  className?: string;
}

/**
 * 列显隐控制：与 MultiSelect 共用搜索/全选/清除能力。
 */
export function ColumnVisibility({
  options,
  value,
  onChange,
  lockedKeys = [],
  className,
}: ColumnVisibilityProps) {
  const visible = Object.entries(value)
    .filter(([key, enabled]) => enabled || lockedKeys.includes(key))
    .map(([key]) => key);

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span className="hidden shrink-0 items-center gap-1 text-xs text-ink-muted sm:inline-flex">
        <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
        显示列
      </span>
      <MultiSelect
        label="显示列"
        options={options.map((item) => ({ ...item, locked: lockedKeys.includes(item.value) }))}
        value={visible}
        onChange={(next) => {
          const nextMap = Object.fromEntries(
            options.map((item) => [item.value, next.includes(item.value)])
          );
          for (const key of lockedKeys) nextMap[key] = true;
          onChange(nextMap);
        }}
        placeholder="选择显示列"
        searchPlaceholder="搜索列…"
        emptyText="暂无可显示列"
        className="w-44 sm:w-56"
      />
    </div>
  );
}
