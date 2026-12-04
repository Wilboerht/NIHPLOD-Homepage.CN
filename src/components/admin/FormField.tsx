"use client";

import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface FormFieldProps {
  label: ReactNode;
  children: ReactNode;
  /** 原生控件时传入，label 会与控件关联；自定义组合控件可省略 */
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  /** 分组标题用 div 渲染，配合 role="group" 使用 */
  labelAs?: "label" | "div";
  className?: string;
  labelClassName?: string;
}

export const fieldLabelCls = "mb-1.5 block text-sm font-medium text-ink";

/**
 * 自定义组合控件的字段壳：统一 label / required / hint / error。
 * - 原生 Input/Select/Textarea/DatePicker 优先直接使用其内置 label；
 * - 单选卡片组、标签组、自定义 textarea 等使用本组件。
 */
export function FormField({
  label,
  children,
  htmlFor,
  required,
  hint,
  error,
  labelAs,
  className,
  labelClassName,
}: FormFieldProps) {
  const autoId = useId();
  const hintId = `${autoId}-hint`;
  const errorId = `${autoId}-error`;
  const resolvedLabelAs = labelAs ?? (htmlFor ? "label" : "div");
  const Label = resolvedLabelAs;
  return (
    <div className={cn("w-full", className)}>
      <Label
        {...(resolvedLabelAs === "label" && htmlFor ? { htmlFor } : {})}
        className={cn(fieldLabelCls, labelClassName)}
      >
        {label}
        {required && (
          <span className="ml-0.5 text-status-danger-fg" aria-hidden="true">
            *
          </span>
        )}
      </Label>
      {children}
      {error ? (
        <p id={errorId} role="alert" className="mt-1.5 text-sm text-status-danger-fg">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="mt-1.5 text-xs text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
