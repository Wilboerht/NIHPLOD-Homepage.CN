"use client";

import type { ReactNode } from "react";
import { Clock, Copy, Eye, EyeOff, Smartphone } from "lucide-react";
import { StatusBadge, IconButton, AdminTooltip as Tooltip } from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { UserAvatar } from "@/components/admin/UserAvatar";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

interface UserProfileCardUser {
  id: string;
  phone: string | null;
  phoneVerified: boolean;
  nickname: string | null;
  avatar: string | null;
  status: string;
  membershipLevel: string | null;
  totalSpent: number | null;
  createdAt: string;
  updatedAt: string;
  accountDeletion?: {
    status: string;
    requestedAt: string;
    scheduledAt: string;
  } | null;
}

interface UserProfileCardProps {
  user: UserProfileCardUser;
  canRevealPhone: boolean;
  revealedPhone: string;
  phoneRevealed: boolean;
  revealingPhone: boolean;
  phoneRevealRemaining: number;
  onRevealPhone: () => void;
  onHidePhone: () => void;
  onCopyId: () => void;
}

function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-2 text-xs">
      <dt className="shrink-0 text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{children}</dd>
    </div>
  );
}

export function UserProfileCard({
  user,
  canRevealPhone,
  revealedPhone,
  phoneRevealed,
  revealingPhone,
  phoneRevealRemaining,
  onRevealPhone,
  onHidePhone,
  onCopyId,
}: UserProfileCardProps) {
  const deletionActive =
    user.accountDeletion &&
    !["CANCELLED", "COMPLETED"].includes(user.accountDeletion.status);

  return (
    <aside className="rounded-card border border-line bg-surface p-4 shadow-sm lg:sticky lg:top-0 lg:w-[300px] lg:shrink-0 lg:self-start">
      <div className="flex items-start gap-3">
        <UserAvatar src={user.avatar} name={user.nickname} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-lg font-semibold leading-tight tracking-tight text-ink">
            {user.nickname || "未设置昵称"}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusBadge domain="userStatus" status={user.status} />
            {user.membershipLevel && (
              <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
            )}
          </div>
        </div>
      </div>

      {deletionActive && (
        <div className="mt-3 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-xs leading-relaxed text-status-warning-strong">
          注销申请中
          {user.accountDeletion?.scheduledAt
            ? ` · 计划 ${formatDateTime(user.accountDeletion.scheduledAt)} 执行`
            : ""}
        </div>
      )}

      <div className="mt-4 space-y-1 border-t border-line-subtle pt-3">
        <div className="flex items-center gap-2 py-1.5 text-sm">
          <Smartphone className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-all font-mono text-ink">
            {revealedPhone || user.phone || "未绑定手机号"}
          </span>
          {user.phoneVerified && (
            <Badge variant="success" className="shrink-0 px-1.5 py-0 text-[10px]">
              已验证
            </Badge>
          )}
          {canRevealPhone &&
            user.phone &&
            user.phone.includes("*") &&
            !phoneRevealed && (
              <Tooltip content="显示完整号码" side="top">
                <IconButton
                  label="显示完整号码"
                  onClick={onRevealPhone}
                  disabled={revealingPhone}
                >
                  {revealingPhone ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </IconButton>
              </Tooltip>
            )}
          {phoneRevealed && (
            <>
              <Tooltip content="隐藏完整号码" side="top">
                <IconButton label="隐藏完整号码" onClick={onHidePhone}>
                  <EyeOff className="h-3.5 w-3.5" />
                </IconButton>
              </Tooltip>
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-ink-muted">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {Math.floor(phoneRevealRemaining / 60)}:
                {String(phoneRevealRemaining % 60).padStart(2, "0")}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 py-1.5 text-sm">
          <span className="shrink-0 text-xs text-ink-muted">ID</span>
          <code className="min-w-0 flex-1 truncate font-mono text-xs" title={user.id}>
            {user.id}
          </code>
          <Tooltip content="复制用户 ID" side="top">
            <IconButton label="复制用户 ID" onClick={onCopyId}>
              <Copy className="h-3.5 w-3.5" />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      <dl className={cn("mt-3 divide-y divide-line-subtle border-t border-line-subtle pt-1")}>
        <FactRow label="注册时间">{formatDateTime(user.createdAt)}</FactRow>
        <FactRow label="最近更新">{formatDateTime(user.updatedAt)}</FactRow>
        {user.totalSpent != null && (
          <FactRow label="累计消费">
            <span className="tabular-nums">¥{user.totalSpent.toLocaleString()}</span>
          </FactRow>
        )}
      </dl>
    </aside>
  );
}
