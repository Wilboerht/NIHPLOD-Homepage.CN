import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { getStatusLabel, getStatusVariant, type StatusDomain } from "@/lib/admin-status";
import { cn } from "@/lib/utils";

interface StatusBadgeProps {
  domain: StatusDomain;
  status: string | null | undefined;
  /** 覆盖注册表中的默认文案（用于同状态不同业务叫法） */
  label?: string;
  /** 徽章前置图标（如方向箭头、圆点） */
  icon?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}

/**
 * 管理端统一状态徽章：颜色由 `src/lib/admin-status.ts` 单一事实源决定。
 * 页面禁止再维护 `STATUS_BADGES / STATUS_META` 颜色映射。
 */
export function StatusBadge({
  domain,
  status,
  label,
  icon,
  size = "sm",
  className,
}: StatusBadgeProps) {
  return (
    <Badge
      variant={getStatusVariant(domain, status)}
      size={size}
      className={cn("whitespace-nowrap", className)}
    >
      {icon && <span className="mr-1 inline-flex shrink-0">{icon}</span>}
      {label ?? getStatusLabel(domain, status)}
    </Badge>
  );
}
