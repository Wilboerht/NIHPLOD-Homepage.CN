"use client";

import type { ComponentProps, ReactNode } from "react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { ApprovalPolicyKey } from "@/lib/admin-approval-policy";
import { AdminTooltip } from "./AdminTooltip";
import { ApprovalRequestDialog, type ApprovalInitialValues } from "./ApprovalRequestDialog";
import { IconButton } from "./IconButton";

interface ApprovalRequestActionProps {
  policyKey: ApprovalPolicyKey;
  initialValues?: ApprovalInitialValues;
  label?: string;
  variant?: ComponentProps<typeof Button>["variant"];
  size?: ComponentProps<typeof Button>["size"];
  className?: string;
  /** 传入后渲染为图标按钮（label 作为 aria-label），用于表格操作列 */
  icon?: ReactNode;
  /** 图标模式的悬浮提示，仅在传入 icon 时生效 */
  tooltip?: string;
}

export function ApprovalRequestAction({
  policyKey,
  initialValues,
  label = "申请 owner 审批",
  variant = "outline",
  size = "sm",
  className,
  icon,
  tooltip,
}: ApprovalRequestActionProps) {
  const [open, setOpen] = useState(false);

  const trigger = icon ? (
    <IconButton label={label} className={className} onClick={() => setOpen(true)}>
      {icon}
    </IconButton>
  ) : (
    <Button variant={variant} size={size} className={className} onClick={() => setOpen(true)}>
      {label}
    </Button>
  );

  return (
    <>
      {icon && tooltip ? <AdminTooltip content={tooltip}>{trigger}</AdminTooltip> : trigger}
      {open && (
        <ApprovalRequestDialog
          open
          onClose={() => setOpen(false)}
          initialPolicyKey={policyKey}
          initialValues={initialValues}
          lockPolicy
        />
      )}
    </>
  );
}
