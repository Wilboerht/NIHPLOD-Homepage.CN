import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type IconButtonVariant = "ghost" | "danger";
type IconButtonSize = "md" | "lg";

const variantCls: Record<IconButtonVariant, string> = {
  ghost: "text-ink-muted hover:text-ink hover:bg-surface-hover",
  danger: "text-ink-muted hover:text-status-danger-fg hover:bg-status-danger-fg/10",
};

const sizeCls: Record<IconButtonSize, string> = {
  md: "p-2 min-h-[44px] min-w-[44px] sm:min-h-[32px] sm:min-w-[32px]",
  lg: "p-2 min-h-[44px] min-w-[44px]",
};

interface IconButtonProps {
  /** 必填：图标按钮没有可见文字，靠 aria-label 传达用途 */
  label: string;
  /** 传 href 时渲染为链接（如"编辑"跳转） */
  href?: string;
  /** 仅链接模式生效：新窗口打开（预览等） */
  target?: "_blank" | "_self";
  onClick?: () => void;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  title?: string;
  className?: string;
  disabled?: boolean;
  children: ReactNode;
}

/** 管理端图标按钮：移动端 44px、桌面端 36px 触控区 */
export function IconButton({
  label,
  href,
  target,
  onClick,
  variant = "ghost",
  size = "md",
  title,
  className,
  disabled = false,
  children,
}: IconButtonProps) {
  const cls = cn(
    "inline-flex items-center justify-center rounded-control transition-colors",
    variantCls[variant],
    sizeCls[size],
    disabled && "cursor-not-allowed opacity-40",
    className
  );
  if (href) {
    return (
      <Link
        href={href}
        target={target}
        rel={target === "_blank" ? "noopener noreferrer" : undefined}
        aria-label={label}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : undefined}
        title={title}
        onClick={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          onClick?.();
        }}
        className={cls}
      >
        {children}
      </Link>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title}
      className={cls}
    >
      {children}
    </button>
  );
}
