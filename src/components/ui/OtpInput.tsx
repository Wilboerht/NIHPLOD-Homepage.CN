"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { cn } from "@/lib/utils";

export type OtpInputStatus = "idle" | "loading" | "success" | "error";

export interface OtpInputHandle {
  focus: () => void;
  blur: () => void;
}

interface OtpInputProps {
  value: string;
  onChange: (value: string) => void;
  /** 填满后调用；父组件可在这里自动提交 */
  onComplete?: (value: string) => void;
  length?: number;
  status?: OtpInputStatus;
  disabled?: boolean;
  autoFocus?: boolean;
  ariaLabel?: string;
  className?: string;
}

const SHAKE_KEYFRAMES: Keyframe[] = [
  { transform: "translateX(0)" },
  { transform: "translateX(-7px)" },
  { transform: "translateX(6px)" },
  { transform: "translateX(-4px)" },
  { transform: "translateX(3px)" },
  { transform: "translateX(0)" },
];

/**
 * 管理端 OTP 输入：隐藏输入框驱动可视化格子，支持粘贴、短信自动填充、自动提交。
 * 交互参考 dissolve OTPInput：聚焦光标、错误抖动、成功/失败着色。
 */
export const OtpInput = forwardRef<OtpInputHandle, OtpInputProps>(function OtpInput(
  {
    value,
    onChange,
    onComplete,
    length = 6,
    status = "idle",
    disabled = false,
    autoFocus = false,
    ariaLabel,
    className,
  },
  ref
) {
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus({ preventScroll: true }),
      blur: () => inputRef.current?.blur(),
    }),
    []
  );

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  useEffect(() => {
    if (status !== "error") return;
    const row = rowRef.current;
    if (!row || typeof row.animate !== "function") return;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    row.animate(SHAKE_KEYFRAMES, { duration: 420, easing: "ease-in-out" });
  }, [status]);

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value.replace(/\D/g, "").slice(0, length);
      onChange(next);
      if (next.length === length) {
        onComplete?.(next);
      }
    },
    [length, onChange, onComplete]
  );

  const activeIndex = Math.min(value.length, length - 1);
  const showCaret = focused && value.length < length && status === "idle";

  return (
    <div className={cn("relative", className)}>
      <div ref={rowRef} className="flex items-center gap-2" aria-hidden="true">
        {Array.from({ length }).map((_, index) => {
          const char = value[index] ?? "";
          const active = focused && index === activeIndex && status === "idle";
          return (
            <div
              key={index}
              className={cn(
                "relative flex h-12 flex-1 items-center justify-center rounded-lg border text-lg font-semibold tabular-nums transition-colors",
                status === "success"
                  ? "border-status-success-line bg-status-success-soft text-status-success-strong"
                  : status === "error"
                    ? "border-status-danger-line bg-status-danger-soft text-status-danger-strong"
                    : active
                      ? "border-brand-primary bg-white text-brand-charcoal ring-2 ring-brand-primary/20"
                      : "border-line-strong bg-white text-brand-charcoal",
                status === "loading" && "border-brand-primary/30 bg-surface-subtle",
                disabled && "opacity-50"
              )}
            >
              {char ? (
                <span key={`${index}-${char}`} className="animate-scale-in">
                  {char}
                </span>
              ) : active && showCaret ? (
                <span className="h-5 w-0.5 animate-pulse rounded-full bg-brand-primary motion-reduce:animate-none" />
              ) : null}
            </div>
          );
        })}
      </div>

      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={length}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel ?? `${length} 位验证码`}
        aria-invalid={status === "error" || undefined}
        spellCheck={false}
        onChange={handleChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="absolute inset-0 z-10 h-full w-full cursor-text rounded-lg bg-transparent text-transparent caret-transparent opacity-[0.01] outline-none disabled:cursor-not-allowed"
      />

      <span className="sr-only" aria-live="polite">
        {status === "loading"
          ? "验证中"
          : status === "success"
            ? "验证成功"
            : status === "error"
              ? "验证码错误"
              : value.length > 0
                ? `已输入 ${value.length} 位，共 ${length} 位`
                : ""}
      </span>
    </div>
  );
});

OtpInput.displayName = "OtpInput";
