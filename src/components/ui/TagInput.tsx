"use client";

import { useState, useId, KeyboardEvent } from "react";
import { X, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

interface TagInputProps {
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  maxTags?: number;
  maxLength?: number;
  label?: string;
  error?: string;
  className?: string;
}

export function TagInput({
  value = [],
  onChange,
  placeholder = "输入后按回车添加",
  maxTags = 20,
  maxLength = 50,
  label,
  error,
  className,
}: TagInputProps) {
  const [input, setInput] = useState("");
  const generatedId = useId();
  const inputId = `${generatedId}-input`;
  const errorId = `${generatedId}-error`;
  const hintId = `${generatedId}-hint`;

  const addTag = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (value.includes(trimmed)) {
      setInput("");
      return;
    }
    if (value.length >= maxTags) return;

    onChange([...value, trimmed]);
    setInput("");
  };

  const removeTag = (index: number) => {
    const newTags = [...value];
    newTags.splice(index, 1);
    onChange(newTags);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addTag();
    } else if (e.key === "Backspace" && !input && value.length > 0) {
      removeTag(value.length - 1);
    }
  };

  return (
    <div className={className}>
      {label && (
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-brand-charcoal/80">
          {label}
        </label>
      )}

      <div
        className={cn(
            "flex min-h-[var(--control-h,auto)] flex-wrap items-center gap-2 rounded-lg border bg-white px-[var(--control-px,1rem)] py-[var(--control-py,0.625rem)]",
          "focus-within:border-brand-primary focus-within:ring-1 focus-within:ring-brand-primary",
          error ? "border-status-danger-fg" : "border-line-strong"
        )}
      >
        {/* 已添加的标签 */}
        {value.map((tag, index) => (
          <span
            key={`${tag}-${index}`}
            className="inline-flex items-center gap-1 rounded-full bg-brand-primary/10 px-3 py-1 text-sm text-brand-primary"
          >
            {tag}
            <button
              type="button"
              onClick={() => removeTag(index)}
              aria-label={`删除标签 ${tag}`}
              className="rounded-full p-0.5 hover:bg-brand-primary/20"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        {/* 输入框 */}
        {value.length < maxTags && (
          <div className="flex flex-1 items-center gap-1">
            <input
              id={inputId}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value.slice(0, maxLength))}
              onKeyDown={handleKeyDown}
              onBlur={addTag}
              placeholder={value.length === 0 ? placeholder : ""}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : hintId}
              className="min-w-[120px] flex-1 border-0 bg-transparent p-0 text-sm focus:outline-none focus:ring-0"
            />
            {input && (
              <button
                type="button"
                onClick={addTag}
                aria-label="添加标签"
                className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-brand-charcoal"
              >
                <Plus className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* 提示信息 */}
      <div className="mt-1.5 flex items-center justify-between text-xs">
        {error ? (
          <span id={errorId} className="text-status-danger-fg">
            {error}
          </span>
        ) : (
          <span id={hintId} className="text-ink-muted">
            按回车添加标签
          </span>
        )}
        <span className="text-ink-muted">
          {value.length}/{maxTags}
        </span>
      </div>
    </div>
  );
}
