"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { AlertCircle, Check, Copy, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { apiPost, ApiError } from "@/lib/api-client";

interface TOTPSetupData {
  qrCode: string;
  secret: string;
  backupCodes: string[];
}

export default function TOTPRecoveryPage() {
  const startedRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [setupData, setSetupData] = useState<TOTPSetupData | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [backupSaved, setBackupSaved] = useState(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    const start = async () => {
      try {
        const data = await apiPost<TOTPSetupData>("/api/admin/totp/recovery/setup/start", {});
        setSetupData(data);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "恢复会话已过期，请重新登录");
      } finally {
        setLoading(false);
      }
    };

    void start();
  }, []);

  const verify = async () => {
    if (!backupSaved) {
      setError("请先确认已安全保存备用码");
      return;
    }
    if (verifyCode.length !== 6) {
      setError("请输入 6 位验证码");
      return;
    }

    setProcessing(true);
    setError("");
    try {
      await apiPost("/api/admin/totp/recovery/setup/verify", { code: verifyCode });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "验证失败，请重试");
    } finally {
      setProcessing(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setError("复制失败，请手动复制");
    }
  };

  return (
    <div className="admin-theme admin-auth flex min-h-dvh items-center justify-center bg-white px-4 py-8">
      <div className="w-full max-w-lg rounded-card border border-line bg-white p-6">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted">
            <ShieldCheck className="h-5 w-5 text-brand-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-brand-charcoal">重新绑定二次验证</h1>
            <p className="text-xs text-ink-muted">
              使用恢复码登录成功，请绑定新的验证器后重新登录。
            </p>
          </div>
        </div>

        {loading && (
          <div className="flex items-center justify-center py-10">
            <Spinner label="加载中" />
          </div>
        )}

        {!loading && error && !setupData && (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-lg border border-status-danger-line bg-status-danger-soft px-4 py-3 text-sm text-status-danger-fg">
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
            <Link href="/admin-login" className="text-sm text-brand-primary hover:underline">
              返回管理员登录
            </Link>
          </div>
        )}

        {done && (
          <div className="space-y-4">
            <div className="rounded-lg border border-status-success-line bg-status-success-soft px-4 py-3 text-sm text-status-success-strong">
              二次验证已重新启用。请使用新验证器重新登录。
            </div>
            <Link
              href="/admin-login"
              className="inline-flex rounded-lg bg-brand-primary px-4 py-2 text-sm font-medium text-white"
            >
              返回登录
            </Link>
          </div>
        )}

        {!loading && setupData && !done && (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-3 rounded-xl border border-line p-4">
              <Image
                src={setupData.qrCode}
                alt="TOTP 二维码"
                width={220}
                height={220}
                unoptimized
              />
              <div className="flex w-full items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-surface-muted px-2 py-1.5 text-xs">
                  {setupData.secret}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText(setupData.secret, "secret")}
                  aria-label="复制密钥"
                >
                  {copied === "secret" ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-medium text-brand-charcoal/70">
                备用码（仅显示一次，请逐个保存）
              </p>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-surface-muted p-3 text-xs">
                {setupData.backupCodes.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => copyText(code, `backup-${code}`)}
                    aria-label={`复制备用码 ${code}`}
                    className="flex min-h-[32px] cursor-pointer items-center justify-between gap-1 rounded px-2 py-1 font-mono transition-colors hover:bg-brand-charcoal/10"
                  >
                    <span>{code}</span>
                    {copied === `backup-${code}` ? (
                      <Check className="h-3 w-3 flex-shrink-0 text-status-success-fg" />
                    ) : (
                      <Copy className="h-3 w-3 flex-shrink-0 text-ink-muted" />
                    )}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-2 text-sm text-brand-charcoal/80">
              <input
                type="checkbox"
                checked={backupSaved}
                onChange={(e) => setBackupSaved(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-brand-primary"
              />
              <span>我已安全保存以上备用码（仅显示一次，丢失后无法找回）</span>
            </label>

            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  label="输入新验证器上的 6 位验证码"
                  inputMode="numeric"
                  maxLength={6}
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="000000"
                />
              </div>
              <Button
                type="button"
                onClick={verify}
                loading={processing}
                disabled={processing || verifyCode.length !== 6 || !backupSaved}
              >
                确认启用
              </Button>
            </div>

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-status-danger-line bg-status-danger-soft px-4 py-3 text-sm text-status-danger-fg">
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
