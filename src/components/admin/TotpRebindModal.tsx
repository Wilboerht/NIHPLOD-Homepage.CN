"use client";

import { useState } from "react";
import Image from "next/image";
import { AlertTriangle, Check, Copy, Eye, EyeOff } from "lucide-react";
import { Alert } from "@/components/admin/Alert";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { apiPost, getApiErrorMessage } from "@/lib/api-client";
import { formatDateTimeNumeric } from "@/lib/format";

interface PendingRebind {
  rebindId: string;
  qrCode: string;
  secret: string;
  backupCodes: string[];
  expiresAt: string;
}

interface TotpRebindModalProps {
  open: boolean;
  onClose: () => void;
  onStatusChanged?: () => void | Promise<void>;
}

export function TotpRebindModal({ open, onClose, onStatusChanged }: TotpRebindModalProps) {
  const toast = useToast();
  const [step, setStep] = useState<"verify" | "bind">("verify");
  const [password, setPassword] = useState("");
  const [currentCode, setCurrentCode] = useState("");
  const [newCode, setNewCode] = useState("");
  const [pending, setPending] = useState<PendingRebind | null>(null);
  const [backupSaved, setBackupSaved] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [error, setError] = useState("");

  const copyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error("复制失败，请手动选择复制");
    }
  };

  const startRebind = async () => {
    if (busy || canceling) return;
    if (!password) {
      setError("请输入当前密码");
      return;
    }
    if (currentCode.trim().length < 6) {
      setError("请输入当前验证码或备用码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await apiPost<PendingRebind>("/api/admin/totp/rebind/start", {
        password,
        totpCode: currentCode.trim(),
      });
      setPending(data);
      setStep("bind");
      setPassword("");
      setCurrentCode("");
      setNewCode("");
      setBackupSaved(false);
      setShowSecret(false);
      try {
        await onStatusChanged?.();
      } catch {
        // pending 已创建；状态刷新失败不影响继续绑定新验证器
      }
    } catch (err) {
      setError(getApiErrorMessage(err, "生成新验证器失败，请稍后重试"));
    } finally {
      setBusy(false);
    }
  };

  const verifyRebind = async () => {
    if (!pending || busy || canceling) return;
    if (!backupSaved) {
      setError("请先确认已安全保存新备用码");
      return;
    }
    if (newCode.length !== 6) {
      setError("请输入新验证器上的 6 位验证码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await apiPost("/api/admin/totp/rebind/verify", {
        rebindId: pending.rebindId,
        code: newCode,
      });
      toast.success("验证器已更换，旧验证器和旧备用码已失效");
      setPending(null);
      try {
        await onStatusChanged?.();
      } catch {
        // 服务端已完成更换；状态刷新失败时仍关闭弹窗
      }
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err, "更换验证器失败，请稍后重试"));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (busy || canceling) return;
    if (pending) {
      setCanceling(true);
      try {
        await apiPost("/api/admin/totp/rebind/cancel", { rebindId: pending.rebindId });
      } catch (err) {
        toast.error(getApiErrorMessage(err, "取消更换失败，待完成流程将在有效期后自动失效"));
      } finally {
        try {
          await onStatusChanged?.();
        } catch {
          // 状态刷新失败不影响用户关闭弹窗，pending 仍会在服务端自然过期
        }
        setCanceling(false);
      }
    }
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={() => void close()}
      title="更换验证器"
      description="完成新验证器验证前，当前验证器和备用码仍然有效；完成后旧因子立即失效。"
      size="lg"
      closeOnBackdrop={false}
      closeOnEscape={false}
      showCloseButton={false}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => void close()} disabled={busy || canceling}>
            {pending ? "取消更换" : "取消"}
          </Button>
          {step === "verify" ? (
            <Button onClick={() => void startRebind()} loading={busy}>
              生成新验证器
            </Button>
          ) : (
            <Button
              onClick={() => void verifyRebind()}
              loading={busy}
              disabled={!backupSaved || newCode.length !== 6 || canceling}
            >
              确认更换
            </Button>
          )}
        </div>
      }
    >
      {step === "verify" ? (
        <div className="space-y-4">
          <Alert tone="info" density="sm">
            验证当前密码和当前验证器后，才会生成新的二维码和备用码。此步骤不会关闭现有二次验证。
          </Alert>
          <Input
            label="当前密码"
            type="password"
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (error) setError("");
            }}
            placeholder="请输入当前登录密码"
            autoComplete="current-password"
          />
          <Input
            label="当前验证码 / 备用码"
            required
            value={currentCode}
            onChange={(event) => {
              setCurrentCode(event.target.value);
              if (error) setError("");
            }}
            placeholder="6 位验证码或当前备用码"
            autoComplete="one-time-code"
            hint="使用备用码验证会立即消耗该备用码"
            className="font-mono"
          />
          {error && <p className="text-sm text-status-danger-fg">{error}</p>}
        </div>
      ) : pending ? (
        <div className="space-y-5">
          <Alert tone="warning" density="sm">
            新验证器验证成功前，旧验证器和旧备用码仍可使用。新备用码仅显示一次，请先离线保存。
            <span className="mt-1 block text-xs">
              本次操作有效期至 {formatDateTimeNumeric(pending.expiresAt)}
            </span>
          </Alert>

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-ink">1. 扫描新的二维码</h3>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <div className="w-fit rounded-control border border-line bg-surface p-2">
                <Image
                  src={pending.qrCode}
                  alt="新 TOTP 二维码"
                  width={180}
                  height={180}
                  className="h-[180px] w-[180px]"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs text-ink-muted">无法扫码时手动输入新密钥</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="max-w-full truncate rounded-control bg-surface-muted px-2.5 py-1.5 font-mono text-xs text-ink-secondary">
                    {showSecret ? pending.secret : "••••••••••••••••"}
                  </code>
                  <Tooltip content={showSecret ? "隐藏密钥" : "显示密钥"} side="top">
                    <button
                      type="button"
                      onClick={() => setShowSecret((value) => !value)}
                      aria-label={showSecret ? "隐藏新密钥" : "显示新密钥"}
                      className="inline-flex text-ink-muted hover:text-ink"
                    >
                      {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </Tooltip>
                  <Tooltip content="复制新密钥" side="top">
                    <button
                      type="button"
                      onClick={() => void copyText(pending.secret, "secret")}
                      aria-label="复制新密钥"
                      className="inline-flex text-ink-muted hover:text-ink"
                    >
                      {copied === "secret" ? (
                        <Check className="h-4 w-4 text-status-success-fg" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium text-ink">2. 保存新备用码</h3>
                <p className="mt-0.5 text-xs text-ink-muted">
                  旧备用码会在新验证器确认后全部失效。
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void copyText(pending.backupCodes.join("\n"), "all-backup")}
                leftIcon={
                  copied === "all-backup" ? (
                    <Check className="h-4 w-4 text-status-success-fg" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )
                }
              >
                复制全部
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {pending.backupCodes.map((code, index) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => void copyText(code, `backup-${index}`)}
                  aria-label={`复制新备用码 ${code}`}
                  className="flex items-center justify-between rounded-control bg-surface-muted px-3 py-2 text-left font-mono text-xs text-ink-secondary transition-colors hover:bg-surface-hover"
                >
                  <span>{code}</span>
                  {copied === `backup-${index}` ? (
                    <Check className="h-3 w-3 text-status-success-fg" />
                  ) : (
                    <Copy className="h-3 w-3 text-ink-muted" />
                  )}
                </button>
              ))}
            </div>
            <div className="rounded-control border border-line px-3 py-2.5">
              <Checkbox
                checked={backupSaved}
                onChange={(checked) => {
                  setBackupSaved(checked);
                  if (error) setError("");
                }}
                label="我已安全保存新备用码"
              />
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-medium text-ink">3. 输入新验证器验证码</h3>
            <Input
              label="新验证器验证码"
              inputMode="numeric"
              maxLength={6}
              value={newCode}
              onChange={(event) => {
                setNewCode(event.target.value.replace(/\D/g, ""));
                if (error) setError("");
              }}
              placeholder="000000"
              autoComplete="one-time-code"
              className="font-mono"
            />
            <p className="flex items-start gap-1.5 text-xs text-ink-muted">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning-fg" />
              验证成功后，旧验证器和旧备用码立即失效。
            </p>
          </section>
          {error && <p className="text-sm text-status-danger-fg">{error}</p>}
        </div>
      ) : null}
    </Modal>
  );
}
