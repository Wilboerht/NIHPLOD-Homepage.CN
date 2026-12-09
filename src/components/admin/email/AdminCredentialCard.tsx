"use client";

import { useState } from "react";
import { Copy, Eye, EyeOff, KeyRound } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { useFreshTotpConfirm } from "@/hooks/useFreshTotpConfirm";
import { apiPost, apiPut } from "@/lib/api-client";
import type { EmailAdminCredentialInfo } from "./types";

interface AdminCredentialCardProps {
  info: EmailAdminCredentialInfo | null;
  onChanged: () => void;
}

function formatTime(value: string | null): string {
  if (!value) return "未设置";
  return new Date(value).toLocaleString("zh-CN");
}

export function AdminCredentialCard({ info, onChanged }: AdminCredentialCardProps) {
  const toast = useToast();
  const { requireFreshTotp, freshTotpModal } = useFreshTotpConfirm();
  const [password, setPassword] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [account, setAccount] = useState(info?.account ?? "postmaster@nihplod.cn");
  const [newPassword, setNewPassword] = useState("");
  const [consoleUrl, setConsoleUrl] = useState(info?.consoleUrl ?? "https://qiye.aliyun.com/");
  const [saving, setSaving] = useState(false);

  const reveal = async () => {
    if (revealing) return;
    const code = await requireFreshTotp("查看邮箱管理员凭据需要一次性验证码（验证后不缓存）");
    if (!code) return;
    setRevealing(true);
    try {
      const result = await apiPost<{ account: string; password: string; consoleUrl: string }>(
        "/api/admin/email/admin-credential/reveal",
        { totpCode: code }
      );
      setPassword(result.password);
      window.setTimeout(() => setPassword(null), 60000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "查看失败");
    } finally {
      setRevealing(false);
    }
  };

  const openUpdate = () => {
    setAccount(info?.account ?? "postmaster@nihplod.cn");
    setConsoleUrl(info?.consoleUrl ?? "https://qiye.aliyun.com/");
    setNewPassword("");
    setUpdateOpen(true);
  };

  const save = async () => {
    if (saving) return;
    const code = await requireFreshTotp("更新邮箱管理员凭据需要一次性验证码");
    if (!code) return;
    setSaving(true);
    try {
      await apiPut("/api/admin/email/admin-credential", {
        account: account.trim(),
        password: newPassword || undefined,
        consoleUrl: consoleUrl.trim(),
        totpCode: code,
      });
      toast.success("管理员凭据已更新");
      setUpdateOpen(false);
      setPassword(null);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新失败");
    } finally {
      setSaving(false);
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("已复制");
    } catch {
      toast.error("复制失败，请手动选择");
    }
  };

  return (
    <div className="rounded-control border border-line bg-surface-subtle px-3 py-2.5">
      {freshTotpModal}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <KeyRound className="h-4 w-4 shrink-0 text-ink-muted" />
          <span className="text-sm font-medium text-ink">阿里云管理凭据</span>
          <Badge size="sm" variant={info?.configured ? "success" : "warning"}>
            {info?.configured ? "已配置" : "未配置"}
          </Badge>
          <span className="text-xs text-ink-muted">仅主管理员 + TOTP</span>
        </div>
        <span className="text-sm text-ink-secondary">
          {info?.account ?? "postmaster@nihplod.cn"}
        </span>
        <span className="font-mono text-sm text-ink">{password ?? "••••••••"}</span>
        {password && (
          <button
            type="button"
            aria-label="复制管理员密码"
            className="rounded p-1 text-ink-muted hover:bg-surface-muted"
            onClick={() => void copy(password)}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            loading={revealing}
            leftIcon={
              password ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />
            }
            onClick={() => (password ? setPassword(null) : void reveal())}
          >
            {password ? "隐藏" : "查看密码"}
          </Button>
          <Button size="sm" variant="ghost" onClick={openUpdate}>
            更新
          </Button>
        </div>
      </div>
      <p className="mt-1.5 text-xs text-ink-muted">
        加密存储 · 每次查看需 TOTP · 最近更新 {formatTime(info?.updatedAt ?? null)}
      </p>

      <Modal
        open={updateOpen}
        onClose={() => setUpdateOpen(false)}
        title="更新邮箱管理员凭据"
        size="sm"
        closeGuard={() => !saving}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUpdateOpen(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button size="sm" loading={saving} onClick={() => void save()}>
              保存
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Input
            label="管理员账号"
            value={account}
            onChange={(event) => setAccount(event.target.value)}
          />
          <Input
            label="管理员密码"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            placeholder={info?.configured ? "留空则不修改" : "请输入管理员密码"}
            autoComplete="new-password"
          />
          <Input
            label="管理后台地址"
            value={consoleUrl}
            onChange={(event) => setConsoleUrl(event.target.value)}
          />
        </div>
      </Modal>
    </div>
  );
}
