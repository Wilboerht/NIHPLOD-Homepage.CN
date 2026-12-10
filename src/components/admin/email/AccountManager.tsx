"use client";

import { useEffect, useState } from "react";
import { Mail, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Empty } from "@/components/ui/Empty";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { apiDelete, apiPatch, apiPost, apiPut } from "@/lib/api-client";
import { AdminCredentialCard } from "./AdminCredentialCard";
import type { EmailAccountSummary, EmailAdminCredentialInfo, EmailSettings } from "./types";
import { EMAIL_ACCOUNT_ROLES } from "@/lib/email/access";

const ROLE_LABELS: Record<string, string> = {
  admin: "管理员",
  ops: "运营",
  support: "客服",
  hr: "人事",
  finance: "财务",
};

interface AccountManagerProps {
  open: boolean;
  onClose: () => void;
  accounts: EmailAccountSummary[];
  settings: EmailSettings;
  canManage: boolean;
  canSync: boolean;
  canViewCredential: boolean;
  credential: EmailAdminCredentialInfo | null;
  onChanged: () => void;
  onSettingsChanged: (settings: EmailSettings) => void;
  onCredentialChanged: () => void;
  onSyncAccount: (accountId: string) => Promise<void>;
}

interface Draft {
  id?: string;
  address: string;
  displayName: string;
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  username: string;
  password: string;
  isEnabled: boolean;
  isDefaultSender: boolean;
  signatureText: string;
  notifyEnabled: boolean;
  notifyTargets: string[];
  allowedRoles: string[];
}

const EMPTY_DRAFT: Draft = {
  address: "",
  displayName: "",
  imapHost: "imap.qiye.aliyun.com",
  imapPort: "993",
  imapSecure: true,
  smtpHost: "smtp.qiye.aliyun.com",
  smtpPort: "465",
  smtpSecure: true,
  username: "",
  password: "",
  isEnabled: true,
  isDefaultSender: false,
  signatureText: "",
  notifyEnabled: true,
  notifyTargets: ["main"],
  allowedRoles: ["admin", "ops", "support"],
};

function toDraft(account: EmailAccountSummary): Draft {
  return {
    id: account.id,
    address: account.address,
    displayName: account.displayName ?? "",
    imapHost: account.imapHost,
    imapPort: String(account.imapPort),
    imapSecure: account.imapSecure,
    smtpHost: account.smtpHost,
    smtpPort: String(account.smtpPort),
    smtpSecure: account.smtpSecure,
    username: account.username,
    password: "",
    isEnabled: account.isEnabled,
    isDefaultSender: account.isDefaultSender,
    signatureText: account.signatureText ?? "",
    notifyEnabled: account.notifyEnabled,
    notifyTargets: account.notifyTargets,
    allowedRoles: account.allowedRoles ?? [],
  };
}

function formatTime(value: string | null): string {
  if (!value) return "从未同步";
  return new Date(value).toLocaleString("zh-CN");
}

export function AccountManager({
  open,
  onClose,
  accounts,
  settings,
  canManage,
  canSync,
  canViewCredential,
  credential,
  onChanged,
  onSettingsChanged,
  onCredentialChanged,
  onSyncAccount,
}: AccountManagerProps) {
  const toast = useToast();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [signature, setSignature] = useState(settings.signatureText ?? "");
  const [savingSignature, setSavingSignature] = useState(false);

  useEffect(() => {
    if (!open) return;
    deferInEffect(() => {
      setDraft(null);
      setSignature(settings.signatureText ?? "");
    });
  }, [open, settings.signatureText]);

  const updateDraft = (patch: Partial<Draft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const toggleTarget = (target: string) => {
    if (!draft) return;
    const next = draft.notifyTargets.includes(target)
      ? draft.notifyTargets.filter((item) => item !== target)
      : [...draft.notifyTargets, target];
    updateDraft({ notifyTargets: next.length > 0 ? next : ["main"] });
  };

  const toggleRole = (role: string) => {
    if (!draft) return;
    const next = draft.allowedRoles.includes(role)
      ? draft.allowedRoles.filter((item) => item !== role)
      : [...draft.allowedRoles, role];
    updateDraft({ allowedRoles: next });
  };

  const save = async () => {
    if (!draft || saving) return;
    if (!draft.address.trim()) {
      toast.error("请填写邮箱地址");
      return;
    }
    if (!draft.id && !draft.password) {
      toast.error("新增邮箱必须填写密码");
      return;
    }
    const payload = {
      address: draft.address.trim(),
      displayName: draft.displayName.trim() || null,
      imapHost: draft.imapHost.trim(),
      imapPort: Number(draft.imapPort),
      imapSecure: draft.imapSecure,
      smtpHost: draft.smtpHost.trim(),
      smtpPort: Number(draft.smtpPort),
      smtpSecure: draft.smtpSecure,
      username: draft.username.trim() || null,
      password: draft.password || undefined,
      isEnabled: draft.isEnabled,
      isDefaultSender: draft.isDefaultSender,
      signatureText: draft.signatureText.trim() || null,
      notifyEnabled: draft.notifyEnabled,
      notifyTargets: draft.notifyTargets,
      allowedRoles: draft.allowedRoles,
    };

    setSaving(true);
    try {
      if (draft.id) {
        await apiPatch(`/api/admin/email/accounts/${draft.id}`, payload);
      } else {
        await apiPost("/api/admin/email/accounts", payload);
      }
      toast.success(draft.id ? "邮箱已更新" : "邮箱已添加");
      setDraft(null);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const syncNow = async (id: string) => {
    if (syncingId) return;
    setSyncingId(id);
    try {
      await onSyncAccount(id);
    } finally {
      setSyncingId(null);
    }
  };

  const test = async (id: string) => {
    setTestingId(id);
    try {
      const result = await apiPost<{
        imap: { ok: boolean; error?: string };
        smtp: { ok: boolean; error?: string };
      }>(`/api/admin/email/accounts/${id}`, undefined, { timeoutMs: 90000 });
      if (result.imap.ok && result.smtp.ok) {
        toast.success("IMAP / SMTP 连接正常");
      } else {
        toast.error(
          `连接失败：IMAP ${result.imap.ok ? "正常" : (result.imap.error ?? "失败")}；SMTP ${
            result.smtp.ok ? "正常" : (result.smtp.error ?? "失败")
          }`
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "测试失败");
    } finally {
      setTestingId(null);
    }
  };

  const disable = async (account: EmailAccountSummary) => {
    if (!window.confirm(`确认停用 ${account.address}？停用后不再自动收信。`)) return;
    try {
      await apiDelete("/api/admin/email/accounts", { id: account.id });
      toast.success("邮箱已停用");
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "停用失败");
    }
  };

  const saveSignature = async () => {
    if (savingSignature) return;
    setSavingSignature(true);
    try {
      const result = await apiPut<EmailSettings>("/api/admin/email/settings", {
        signatureText: signature.trim() || null,
      });
      onSettingsChanged(result);
      toast.success("签名已保存");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSavingSignature(false);
    }
  };

  const footer = draft ? (
    <div className="flex flex-wrap justify-end gap-3">
      <Button variant="outline" size="sm" onClick={() => setDraft(null)} disabled={saving}>
        返回
      </Button>
      <Button size="sm" loading={saving} onClick={() => void save()}>
        保存邮箱
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap justify-end">
      <Button variant="outline" size="sm" onClick={onClose}>
        关闭
      </Button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="邮箱账号与签名"
      size="xl"
      mobileFullScreen
      footer={footer}
      closeGuard={() => {
        if (saving) return false;
        if (draft) {
          setDraft(null);
          return false;
        }
        return true;
      }}
    >
      {draft ? (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="邮箱地址"
              value={draft.address}
              onChange={(event) => updateDraft({ address: event.target.value })}
              placeholder="service@nihplod.cn"
            />
            <Input
              label="显示名称"
              value={draft.displayName}
              onChange={(event) => updateDraft({ displayName: event.target.value })}
              placeholder="NIHPLOD 客服"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="登录账号"
              value={draft.username}
              onChange={(event) => updateDraft({ username: event.target.value })}
              placeholder="留空则使用邮箱地址"
            />
            <Input
              label={draft.id ? "新密码（留空不修改）" : "邮箱密码"}
              type="password"
              value={draft.password}
              onChange={(event) => updateDraft({ password: event.target.value })}
              autoComplete="new-password"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <Input
                label="IMAP 服务器"
                value={draft.imapHost}
                onChange={(event) => updateDraft({ imapHost: event.target.value })}
              />
            </div>
            <Input
              label="端口"
              value={draft.imapPort}
              onChange={(event) => updateDraft({ imapPort: event.target.value })}
            />
            <div className="flex items-end pb-2">
              <Switch
                label="SSL"
                checked={draft.imapSecure}
                onChange={(value) => updateDraft({ imapSecure: value })}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <Input
                label="SMTP 服务器"
                value={draft.smtpHost}
                onChange={(event) => updateDraft({ smtpHost: event.target.value })}
              />
            </div>
            <Input
              label="端口"
              value={draft.smtpPort}
              onChange={(event) => updateDraft({ smtpPort: event.target.value })}
            />
            <div className="flex items-end pb-2">
              <Switch
                label="SSL"
                checked={draft.smtpSecure}
                onChange={(value) => updateDraft({ smtpSecure: value })}
              />
            </div>
          </div>

          <Textarea
            label="该邮箱签名（留空使用全局签名）"
            value={draft.signatureText}
            onChange={(event) => updateDraft({ signatureText: event.target.value })}
            rows={3}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Switch
              label="启用该邮箱"
              checked={draft.isEnabled}
              onChange={(value) => updateDraft({ isEnabled: value })}
            />
            <Switch
              label="设为默认发件邮箱"
              checked={draft.isDefaultSender}
              onChange={(value) => updateDraft({ isDefaultSender: value })}
            />
          </div>

          <div className="space-y-2 rounded-control border border-line p-3">
            <Switch
              label="收到新邮件时发送企业微信通知"
              checked={draft.notifyEnabled}
              onChange={(value) => updateDraft({ notifyEnabled: value })}
            />
            <div className="grid gap-2 pl-11 sm:grid-cols-2">
              {[
                { value: "main", label: "综合管理群" },
                { value: "ops", label: "运营群" },
              ].map((target) => (
                <Checkbox
                  key={target.value}
                  label={target.label}
                  checked={draft.notifyTargets.includes(target.value)}
                  onChange={() => toggleTarget(target.value)}
                />
              ))}
            </div>
          </div>

          <div className="space-y-2 rounded-control border border-line p-3">
            <p className="text-sm font-medium text-ink">邮箱访问角色</p>
            <p className="text-xs text-ink-muted">
              主管理员始终可见；勾选的角色可查看和操作该邮箱。未勾选任何角色时仅主管理员可见。
            </p>
            <div className="grid gap-2 sm:grid-cols-3">
              {EMAIL_ACCOUNT_ROLES.map((role) => (
                <Checkbox
                  key={role}
                  label={ROLE_LABELS[role] ?? role}
                  checked={draft.allowedRoles.includes(role)}
                  onChange={() => toggleRole(role)}
                />
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-2 rounded-control border border-line p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">统一签名</h3>
              <Button
                size="sm"
                variant="outline"
                loading={savingSignature}
                disabled={!canManage}
                onClick={() => void saveSignature()}
              >
                保存签名
              </Button>
            </div>
            <Textarea
              label="所有邮箱默认追加的签名"
              value={signature}
              onChange={(event) => setSignature(event.target.value)}
              rows={4}
              disabled={!canManage}
              placeholder={"NIHPLOD 旎柏\n官网：https://nihplod.cn"}
            />
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-ink">邮箱账号</h3>
              {canManage && (
                <Button
                  size="sm"
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => setDraft({ ...EMPTY_DRAFT })}
                >
                  新增邮箱
                </Button>
              )}
            </div>

            {accounts.length === 0 ? (
              <Empty
                title="还没有邮箱账号"
                description="新增 service@nihplod.cn 等独立账号后即可收发邮件。"
              />
            ) : (
              <ul className="divide-y divide-line rounded-control border border-line">
                {accounts.map((account) => (
                  <li
                    key={account.id}
                    className="flex flex-wrap items-start justify-between gap-3 p-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium text-ink">
                          {account.address}
                        </span>
                        {account.isDefaultSender && <Badge size="sm">默认发件</Badge>}
                        <Badge size="sm" variant={account.isEnabled ? "success" : "secondary"}>
                          {account.isEnabled ? "启用" : "停用"}
                        </Badge>
                        {account.notifyEnabled && (
                          <Badge size="sm" variant="info">
                            企微通知
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-ink-muted">
                        最近同步：{formatTime(account.lastSyncAt)}
                        {account.lastSyncError ? ` · 异常：${account.lastSyncError}` : ""}
                      </p>
                    </div>
                    {(canManage || canSync) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {canSync && (
                          <Button
                            size="sm"
                            variant="outline"
                            leftIcon={<Mail className="h-3.5 w-3.5" />}
                            loading={syncingId === account.id}
                            disabled={!account.isEnabled || syncingId !== null}
                            onClick={() => void syncNow(account.id)}
                          >
                            同步
                          </Button>
                        )}
                        {canManage && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                              loading={testingId === account.id}
                              onClick={() => void test(account.id)}
                            >
                              测试连接
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              leftIcon={<Pencil className="h-3.5 w-3.5" />}
                              onClick={() => setDraft(toDraft(account))}
                            >
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                              onClick={() => void disable(account)}
                            >
                              停用
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canViewCredential && (
            <AdminCredentialCard info={credential} onChanged={onCredentialChanged} />
          )}
        </div>
      )}
    </Modal>
  );
}
