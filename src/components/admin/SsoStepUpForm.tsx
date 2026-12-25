"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { apiPost, ApiError, getApiErrorMessage } from "@/lib/api-client";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { OtpInput } from "@/components/ui/OtpInput";
import { Alert } from "./Alert";

interface Props {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string;
  action: string;
  actionLabel: string;
  resourceId: string;
}

interface TicketResponse {
  ticket: string;
  redirectUri: string;
  state: string;
  action: string;
  resourceId: string;
  expiresIn: number;
}

export function SsoStepUpForm({
  clientId,
  clientName,
  redirectUri,
  state,
  action,
  actionLabel,
  resourceId,
}: Props) {
  const [totpCode, setTotpCode] = useState("");
  const [totpMode, setTotpMode] = useState<"otp" | "backup">("otp");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  const submit = async (codeOverride?: string) => {
    const code = (codeOverride ?? totpCode).trim();
    if (totpMode === "otp" && !/^\d{6}$/.test(code)) {
      setError("请输入身份验证器中的 6 位验证码");
      return;
    }
    if (totpMode === "backup" && code.length < 6) {
      setError("请输入备用码或恢复码");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await apiPost<TicketResponse>("/api/admin/sso/step-up/ticket", {
        clientId,
        redirectUri,
        state,
        action,
        resourceId,
        totpCode: code,
      });
      const form = document.createElement("form");
      form.method = "POST";
      form.action = data.redirectUri;
      for (const [name, value] of Object.entries({
        ticket: data.ticket,
        state: data.state,
      })) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    } catch (err) {
      if (err instanceof ApiError && err.code === "TOTP_NOT_ENABLED") {
        setError("请先在主站「管理员安全中心」启用二次验证（TOTP）。");
      } else {
        setError(getApiErrorMessage(err, "二次验证失败，请重试"));
      }
      setLoading(false);
    }
  };

  const switchMode = () => {
    setTotpMode((mode) => (mode === "otp" ? "backup" : "otp"));
    setTotpCode("");
    setError(null);
    if (totpMode === "otp") requestAnimationFrame(() => backupInputRef.current?.focus());
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface-subtle px-4 py-8">
      <div className="w-full max-w-md rounded-card border border-line bg-surface p-6 sm:p-8">
        <div className="flex items-start gap-3">
          <span className="rounded-control bg-brand-primary/10 p-2.5 text-brand-primary">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">高风险操作验证</h1>
            <p className="mt-1 text-sm text-ink-muted">
              {clientName} · {actionLabel}
            </p>
          </div>
        </div>

        <Alert tone="warning" density="sm" icon={null} role="status" className="mt-5">
          这是一次性、短时有效的操作授权，仅对当前证书有效。完成后页面会自动返回 {clientName}。
        </Alert>

        <div className="mt-3 rounded-control border border-line bg-surface-muted px-3 py-2 text-xs text-ink-muted">
          <span className="font-medium">操作对象：</span>
          <code className="break-all font-mono">
            {resourceId === "new" ? "新证书（核发后生成）" : resourceId}
          </code>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          {totpMode === "backup" ? (
            <label htmlFor="sso-step-up-code" className="text-sm font-medium text-ink">
              备用码 / 恢复码
            </label>
          ) : (
            <span className="text-sm font-medium text-ink">身份验证器验证码</span>
          )}
          <button
            type="button"
            onClick={switchMode}
            disabled={loading}
            className="inline-flex min-h-11 items-center text-xs text-brand-primary underline-offset-2 hover:underline disabled:opacity-50"
          >
            {totpMode === "otp" ? "使用备用码 / 恢复码" : "使用动态验证码"}
          </button>
        </div>
        {totpMode === "otp" ? (
          <OtpInput
            className="mt-2"
            value={totpCode}
            onChange={(value) => {
              setTotpCode(value);
              setError(null);
            }}
            onComplete={(code) => void submit(code)}
            disabled={loading}
            autoFocus
            ariaLabel="6 位身份验证器验证码"
          />
        ) : (
          <Input
            id="sso-step-up-code"
            ref={backupInputRef}
            className="mt-2"
            autoComplete="one-time-code"
            maxLength={64}
            placeholder="请输入备用码或恢复码"
            value={totpCode}
            onChange={(event) => {
              setTotpCode(event.target.value.replace(/[^0-9A-Za-z]/g, ""));
              setError(null);
            }}
            disabled={loading}
            error={error ?? undefined}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
        )}

        {error && totpMode === "otp" && (
          <p role="alert" className="mt-3 text-sm text-status-danger-fg">
            {error}
          </p>
        )}

        <Button className="mt-5 w-full" onClick={() => void submit()} loading={loading}>
          验证并继续
        </Button>

        <div className="mt-4 text-center text-xs text-ink-muted">
          <Link href="/admin/settings/totp" className="text-brand-primary hover:underline">
            管理主站二次验证
          </Link>
        </div>
      </div>
    </div>
  );
}
