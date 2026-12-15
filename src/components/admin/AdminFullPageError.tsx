import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface AdminFullPageErrorProps {
  icon?: ReactNode;
  title: string;
  description: string;
  actions?: ReactNode;
  className?: string;
}

export function AdminFullPageError({
  icon,
  title,
  description,
  actions,
  className,
}: AdminFullPageErrorProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center",
        className
      )}
    >
      {icon && (
        <span className="text-ink-muted [&_svg]:h-12 [&_svg]:w-12" aria-hidden="true">
          {icon}
        </span>
      )}
      <p className="text-base font-medium text-ink-secondary">{title}</p>
      <p className="max-w-md text-sm text-ink-muted">{description}</p>
      {actions && (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}
