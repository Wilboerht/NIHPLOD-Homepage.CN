"use client";

import { Eye, EyeOff, CheckCircle } from "lucide-react";
import {
  pcInputClass,
  pcInputErrorClass,
  pcBtnClass,
  mobileInputClass,
  mobileInputFlexClass,
  mobileInputErrorClass,
  mobileInputErrorFlexClass,
  mobileBtnClass,
} from "./auth-styles";
import { PASSWORD_MAX_LENGTH } from "./auth-utils";
import { PasswordRulesChecklist } from "@/components/ui/PasswordRulesChecklist";
import { AgreementCheckbox } from "./LoginForm";
import { AuthFieldError, type AuthFieldErrors } from "./AuthFieldError";
import { AuthFormNotice } from "./AuthFormNotice";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

export interface WechatBindFormProps {
  variant: "pc" | "mobile";
  regPhone: string;
  regCode: string;
  regPassword: string;
  showPassword: boolean;
  regCodeSending: boolean;
  regCountdown: number;
  loading: boolean;
  mobileAgreed: boolean;
  agreementShake: number;
  /** 字段级内联错误 */
  errors?: AuthFieldErrors;
  /** 表单级错误（服务端返回），展示在提交按钮上方 */
  formError?: string;
  /** PoW 人机验证求解中：按钮原位显示「核验中…」 */
  captchaSolving?: boolean;
  onRegPhoneChange: (v: string) => void;
  onRegCodeChange: (v: string) => void;
  onRegPasswordChange: (v: string) => void;
  onShowPasswordToggle: () => void;
  onMobileAgreedChange: (v: boolean) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSendRegCode: () => void;
}

export function WechatBindForm({
  variant,
  regPhone,
  regCode,
  regPassword,
  showPassword,
  regCodeSending,
  regCountdown,
  loading,
  mobileAgreed,
  agreementShake,
  errors,
  formError,
  captchaSolving,
  onRegPhoneChange,
  onRegCodeChange,
  onRegPasswordChange,
  onShowPasswordToggle,
  onMobileAgreedChange,
  onSubmit,
  onSendRegCode,
}: WechatBindFormProps) {
  if (variant === "pc") {
    return (
      <>
        <form onSubmit={onSubmit} className="space-y-6">
          <div>
            <input
              type="tel"
              required
              value={regPhone}
              onChange={(e) => onRegPhoneChange(e.target.value)}
              className={errors?.phone ? pcInputErrorClass : pcInputClass}
              maxLength={11}
              placeholder="手机号"
              aria-label="手机号"
              aria-invalid={Boolean(errors?.phone)}
              aria-describedby={errors?.phone ? "auth-phone-error" : undefined}
            />
            <AuthFieldError id="auth-phone-error" message={errors?.phone} />
          </div>
          <div>
            <div className="relative flex gap-3">
              <input
                type="text"
                required
                maxLength={6}
                value={regCode}
                onChange={(e) => onRegCodeChange(e.target.value)}
                className={`${errors?.code ? pcInputErrorClass : pcInputClass} flex-1`}
                placeholder="验证码"
                aria-label="验证码"
                aria-invalid={Boolean(errors?.code)}
                aria-describedby={errors?.code ? "auth-code-error" : undefined}
              />
              <button
                type="button"
                onClick={onSendRegCode}
                disabled={regCodeSending || regCountdown > 0 || !regPhone || captchaSolving}
                className="mb-2 shrink-0 self-end border border-brand-charcoal/25 px-4 py-2 text-xs font-light tracking-[0.12em] text-brand-charcoal/80 transition-all hover:bg-brand-charcoal/[0.02] disabled:opacity-30"
              >
                {captchaSolving ? "核验中…" : regCountdown > 0 ? `${regCountdown}s` : "获取"}
              </button>
            </div>
            <AuthFieldError id="auth-code-error" message={errors?.code} />
            {!errors?.code && regCountdown > 0 && (
              <p className="mt-1.5 text-xs tracking-wide text-brand-charcoal/70">
                {SMS_CODE_REQUEST_ACCEPTED_MESSAGE}
              </p>
            )}
          </div>
          <div>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={regPassword}
                onChange={(e) => onRegPasswordChange(e.target.value)}
                className={`${errors?.password ? pcInputErrorClass : pcInputClass} pr-10`}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                placeholder="设置登录密码（可选，留空将自动生成）"
                aria-label="设置登录密码（可选，留空将自动生成）"
                aria-invalid={Boolean(errors?.password)}
                aria-describedby={errors?.password ? "auth-password-error" : undefined}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <AuthFieldError id="auth-password-error" message={errors?.password} />
            {regPassword.length > 0 && (
              <PasswordRulesChecklist password={regPassword} className="mt-1.5" />
            )}
          </div>
          <AgreementCheckbox
            checked={mobileAgreed}
            onChange={onMobileAgreedChange}
            agreementShake={agreementShake}
            error={errors?.agreement}
          />
          <AuthFormNotice message={formError} />
          <button type="submit" disabled={loading} className={pcBtnClass}>
            {loading ? (
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal" />
            ) : (
              <>
                <span>绑定手机号</span> <CheckCircle size={16} />
              </>
            )}
          </button>
        </form>
        <p className="mt-6 text-center text-xs text-brand-charcoal/70">
          授权已过期或绑定失败？
          <a href="/api/auth/wechat" className="text-blue-600 hover:underline">
            重新扫码授权
          </a>
        </p>
      </>
    );
  }

  // Mobile
  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={onSubmit} className="w-full space-y-4">
        <div>
          <input
            type="tel"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="tel"
            required
            value={regPhone}
            onChange={(e) => onRegPhoneChange(e.target.value.replace(/\D/g, "").slice(0, 11))}
            maxLength={11}
            placeholder="手机号"
            aria-label="手机号"
            aria-invalid={Boolean(errors?.phone)}
            aria-describedby={errors?.phone ? "auth-phone-error" : undefined}
            className={errors?.phone ? mobileInputErrorClass : mobileInputClass}
          />
          <AuthFieldError id="auth-phone-error" message={errors?.phone} />
        </div>
        <div>
          <div className="relative flex gap-2">
            <input
              type="text"
              required
              maxLength={6}
              value={regCode}
              onChange={(e) => onRegCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="验证码"
              aria-label="验证码"
              aria-invalid={Boolean(errors?.code)}
              aria-describedby={errors?.code ? "auth-code-error" : undefined}
              className={errors?.code ? mobileInputErrorFlexClass : mobileInputFlexClass}
            />
            <button
              type="button"
              onClick={onSendRegCode}
              disabled={
                regCodeSending || regCountdown > 0 || regPhone.length !== 11 || captchaSolving
              }
              className="mb-2 inline-flex h-12 shrink-0 items-center justify-center self-end border border-brand-charcoal/25 px-3 text-xs font-light tracking-[0.12em] text-brand-charcoal/80 transition-all disabled:opacity-30"
            >
              {captchaSolving ? "核验中…" : regCountdown > 0 ? `${regCountdown}s` : "获取验证码"}
            </button>
          </div>
          <AuthFieldError id="auth-code-error" message={errors?.code} />
          {!errors?.code && regCountdown > 0 && (
            <p className="mt-1.5 text-xs tracking-wide text-brand-charcoal/70">
              {SMS_CODE_REQUEST_ACCEPTED_MESSAGE}
            </p>
          )}
        </div>
        <div>
          <div className="relative">
            <input
              type={showPassword ? "text" : "password"}
              value={regPassword}
              onChange={(e) => onRegPasswordChange(e.target.value)}
              placeholder="设置登录密码（可选，留空将自动生成）"
              aria-label="设置登录密码（可选，留空将自动生成）"
              aria-invalid={Boolean(errors?.password)}
              aria-describedby={errors?.password ? "auth-password-error" : undefined}
              maxLength={PASSWORD_MAX_LENGTH}
              autoComplete="new-password"
              className={`${errors?.password ? mobileInputErrorClass : mobileInputClass} pr-10`}
            />
            <button
              type="button"
              onClick={onShowPasswordToggle}
              className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          <AuthFieldError id="auth-password-error" message={errors?.password} />
          {regPassword.length > 0 && (
            <PasswordRulesChecklist password={regPassword} className="mt-1.5" />
          )}
        </div>
        <AgreementCheckbox
          checked={mobileAgreed}
          onChange={onMobileAgreedChange}
          agreementShake={agreementShake}
          error={errors?.agreement}
        />
        <AuthFormNotice message={formError} />
        <div className="pt-2">
          <button type="submit" disabled={loading} className={mobileBtnClass}>
            <span className="relative z-10 flex items-center justify-center gap-2">
              {loading ? (
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal" />
              ) : (
                <>绑定手机号</>
              )}
            </span>
          </button>
        </div>
      </form>
      <p className="text-center text-xs text-brand-charcoal/70">
        授权已过期或绑定失败？
        <a href="/api/auth/wechat" className="text-blue-600 hover:underline">
          重新扫码授权
        </a>
      </p>
    </div>
  );
}
