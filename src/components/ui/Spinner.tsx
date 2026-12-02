import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface SpinnerProps {
  size?: "sm" | "md" | "lg";
  className?: string;
  /** 提供后输出 role="status" 与可读文案；未提供时对屏幕阅读器隐藏 */
  label?: string;
}

const sizeCls = {
  sm: "h-4 w-4",
  md: "h-6 w-6",
  lg: "h-8 w-8",
};

/** 统一加载指示器：替代页面内手写的 border-spinner。 */
export function Spinner({ size = "md", className, label }: SpinnerProps) {
  return (
    <Loader2
      className={cn("animate-spin text-brand-primary", sizeCls[size], className)}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
