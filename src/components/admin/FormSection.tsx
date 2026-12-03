import type { ReactNode } from "react";
import { PanelCard } from "./PanelCard";

interface FormSectionProps {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** compact 用于长表单，标题与内边距更紧凑。 */
  density?: "default" | "compact";
}

export function FormSection({
  title,
  description,
  action,
  children,
  className,
  density = "default",
}: FormSectionProps) {
  const compact = density === "compact";
  return (
    <PanelCard
      title={title}
      description={description}
      action={action}
      padding={compact ? "md" : "lg"}
      titleClassName={compact ? "text-sm font-semibold" : "text-base font-medium"}
      descriptionClassName={compact ? "text-xs" : "text-sm"}
      headerClassName={compact ? "mb-4" : "mb-4 sm:mb-6"}
      className={className}
    >
      {children}
    </PanelCard>
  );
}
