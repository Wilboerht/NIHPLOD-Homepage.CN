import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageStackProps {
  children: ReactNode;
  className?: string;
}

/**
 * 管理端页面根容器：统一页面纵向节奏（24px）。
 * 页面不再各自写 `space-y-6` / `gap-5` / `space-y-4`。
 */
export function PageStack({ children, className }: PageStackProps) {
  return <div className={cn("flex flex-col gap-6", className)}>{children}</div>;
}
