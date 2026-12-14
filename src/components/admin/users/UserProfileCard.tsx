"use client";

import type { ReactNode } from "react";
import { Clock, Copy, Eye, EyeOff, Fingerprint, Smartphone } from "lucide-react";
import { StatusBadge, IconButton, AdminTooltip as Tooltip, Alert } from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { UserAvatar } from "@/components/admin/UserAvatar";
import { formatDateTime, formatPhoneDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";

interface UserProfileCardUser {
  id: string;
  phone: string | null;
  phoneVerified: boolean;
  nickname: string | null;
  avatar: string | null;
  status: string;
  membershipLevel: string | null;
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
  onCopyPhone: () => void;
  /** 快捷操作区（调整积分、重置密码等），随身份卡常驻侧栏 */
  actions?: ReactNode;
  /** 名称下方的关键上下文摘要（注册时长、累计消费、最近登录等） */
  summary?: string;
  /** 桌面端分区导航，移动端隐藏在页签条中 */
  navigation?: ReactNode;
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
  onCopyPhone,
  actions,
  summary,
  navigation,
}: UserProfileCardProps) {
  const deletionActive =
    user.accountDeletion && !["CANCELLED", "COMPLETED"].includes(user.accountDeletion.status);
  const phoneVisible = phoneRevealed && Boolean(revealedPhone);
  const phoneMasked = Boolean(user.phone?.includes("*"));
  const canCopyPhone = Boolean(user.phone) && (!phoneMasked || phoneVisible);
  const showStatus = user.status !== "ACTIVE";
  const phoneDisplay = phoneVisible
    ? formatPhoneDisplay(revealedPhone)
    : formatPhoneDisplay(user.phone) || "未绑定手机号";
  const copyHoverClass =
    "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100";

  return (
    <section className="rounded-surface border border-line bg-surface p-4 shadow-popover">
      <div className="flex items-start gap-3 max-lg:pr-12">
        <UserAvatar src={user.avatar} name={user.nickname} size="md" />
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-base font-medium leading-snug text-ink">
            {user.nickname || "未设置昵称"}
          </h2>
          {(showStatus || user.membershipLevel) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {showStatus && <StatusBadge domain="userStatus" status={user.status} />}
              {user.membershipLevel && (
                <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
              )}
            </div>
          )}
          {summary && <p className="mt-2 text-xs leading-relaxed text-ink-muted">{summary}</p>}
        </div>
      </div>

      {deletionActive && (
        <Alert tone="warning" density="sm" className="mt-3">
          注销申请中
          {user.accountDeletion?.scheduledAt
            ? ` · 计划 ${formatDateTime(user.accountDeletion.scheduledAt)} 执行`
            : ""}
        </Alert>
      )}

      <div className="mt-4 divide-y divide-line-subtle border-t border-line-subtle">
        <div className="group grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-2 py-2">
          <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-[11px] leading-4 text-ink-muted">手机号</p>
            <button
              type="button"
              onClick={canCopyPhone ? onCopyPhone : undefined}
              disabled={!canCopyPhone}
              title={canCopyPhone ? "点击复制手机号" : undefined}
              className={cn(
                "block max-w-full break-all text-left font-mono text-sm text-ink transition-colors",
                canCopyPhone && "hover:text-brand-primary"
              )}
            >
              {phoneDisplay}
            </button>
            {(user.phone || phoneRevealed) && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {user.phone ? (
                  user.phoneVerified ? (
                    <Badge variant="success">已验证</Badge>
                  ) : (
                    <Badge variant="warning">未验证</Badge>
                  )
                ) : null}
                {phoneRevealed && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-ink-muted"
                    aria-live="polite"
                  >
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    {Math.floor(phoneRevealRemaining / 60)}:
                    {String(phoneRevealRemaining % 60).padStart(2, "0")}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-1">
            {canRevealPhone && phoneMasked && !phoneRevealed && (
              <Tooltip content="显示完整号码" side="top">
                <IconButton label="显示完整号码" onClick={onRevealPhone} disabled={revealingPhone}>
                  {revealingPhone ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </IconButton>
              </Tooltip>
            )}
            {phoneRevealed && (
              <Tooltip content="隐藏完整号码" side="top">
                <IconButton label="隐藏完整号码" onClick={onHidePhone}>
                  <EyeOff className="h-3.5 w-3.5" />
                </IconButton>
              </Tooltip>
            )}
            {canCopyPhone && (
              <Tooltip content="复制手机号" side="top">
                <IconButton label="复制手机号" onClick={onCopyPhone} className={copyHoverClass}>
                  <Copy className="h-3.5 w-3.5" />
                </IconButton>
              </Tooltip>
            )}
          </div>
        </div>

        <div className="group grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-2 py-2">
          <Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-[11px] leading-4 text-ink-muted">用户 ID</p>
            <button
              type="button"
              onClick={onCopyId}
              title="点击复制用户 ID"
              className="block max-w-full truncate text-left font-mono text-xs text-ink transition-colors hover:text-brand-primary"
            >
              {user.id}
            </button>
          </div>
          <Tooltip content="复制用户 ID" side="top">
            <IconButton label="复制用户 ID" onClick={onCopyId} className={copyHoverClass}>
              <Copy className="h-3.5 w-3.5" />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      {actions && <div className="mt-3 border-t border-line-subtle pt-3">{actions}</div>}
      {navigation}
    </section>
  );
}
