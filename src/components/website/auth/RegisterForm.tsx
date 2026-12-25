"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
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
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "./auth-utils";
import { PasswordRulesChecklist } from "@/components/ui/PasswordRulesChecklist";
import { AgreementCheckbox } from "./LoginForm";
import { AuthFieldError, type AuthFieldErrors } from "./AuthFieldError";
import { AuthFormNotice } from "./AuthFormNotice";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

export interface RegisterFormProps {
  variant: "pc" | "mobile";
  regName: string;
  regPhone: string;
  regCode: string;
  regPassword: string;
  regConfirmPassword: string;
  showPassword: boolean;
  regCodeSending: boolean;
  regCountdown: number;
  mobileAgreed: boolean;
  agreementShake: number;
  loading: boolean;
  /** 字段级内联错误 */
  errors?: AuthFieldErrors;
  /** 表单级错误（服务端返回），展示在提交按钮上方 */
  formError?: string;
  /** PoW 人机验证求解中：按钮原位显示「核验中…」 */
  captchaSolving?: boolean;
  onRegNameChange: (v: string) => void;
  onRegPhoneChange: (v: string) => void;
  onRegCodeChange: (v: string) => void;
  onRegPasswordChange: (v: string) => void;
  onRegConfirmPasswordChange: (v: string) => void;
  onShowPasswordToggle: () => void;
  onMobileAgreedChange: (v: boolean) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSendRegCode: () => void;
  onSwitchToLogin: () => void;
}

export function RegisterForm({
  variant,
  regName,
  regPhone,
  regCode,
  regPassword,
  regConfirmPassword,
  showPassword,
  regCodeSending,
  regCountdown,
  mobileAgreed,
  agreementShake,
  loading,
  errors,
  formError,
  captchaSolving,
  onRegNameChange,
  onRegPhoneChange,
  onRegCodeChange,
  onRegPasswordChange,
  onRegConfirmPasswordChange,
  onShowPasswordToggle,
  onMobileAgreedChange,
  onSubmit,
  onSendRegCode,
  onSwitchToLogin,
}: RegisterFormProps) {
  const [mobileStep, setMobileStep] = useState<"contact" | "password">("contact");
  const mobileContactComplete =
    /^1[3-9]\d{9}$/.test(regPhone) && /^\d{6}$/.test(regCode) && !regCodeSending && !captchaSolving;

  const agreementCheckbox = (
    <AgreementCheckbox
      id="register-agreement"
      checked={mobileAgreed}
      onChange={onMobileAgreedChange}
      agreementShake={agreementShake}
      error={errors?.agreement}
    />
  );

  if (variant === "pc") {
    return (
      <>
        <form onSubmit={onSubmit} className="space-y-8">
          {/* 姓名后端为 optional，前端不强制必填（与后端对齐） */}
          <input
            type="text"
            value={regName}
            onChange={(e) => onRegNameChange(e.target.value)}
            className={pcInputClass}
            autoComplete="name"
            placeholder="昵称或名字（选填）"
            aria-label="昵称或名字（选填）"
          />
          <div>
            <input
              type="tel"
              required
              value={regPhone}
              onChange={(e) => onRegPhoneChange(e.target.value.replace(/\D/g, "").slice(0, 11))}
              className={errors?.phone ? pcInputErrorClass : pcInputClass}
              maxLength={11}
              autoComplete="tel"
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
                onChange={(e) => onRegCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className={`${errors?.code ? pcInputErrorClass : pcInputClass} flex-1`}
                autoComplete="one-time-code"
                placeholder="验证码"
                aria-label="验证码"
                aria-invalid={Boolean(errors?.code)}
                aria-describedby={errors?.code ? "auth-code-error" : undefined}
              />
              <button
                type="button"
                onClick={onSendRegCode}
                disabled={
                  regCodeSending || regCountdown > 0 || regPhone.length !== 11 || captchaSolving
                }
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
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regPassword}
                onChange={(e) => onRegPasswordChange(e.target.value)}
                className={`${errors?.password ? pcInputErrorClass : pcInputClass} pr-10`}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                placeholder="密码（8-32位，含大小写字母和数字）"
                aria-label="密码（8-32位，含大小写字母和数字）"
                aria-invalid={Boolean(errors?.password)}
                aria-describedby={errors?.password ? "auth-password-error" : undefined}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <AuthFieldError id="auth-password-error" message={errors?.password} />
            <PasswordRulesChecklist password={regPassword} className="mt-1.5" />
          </div>
          <div>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regConfirmPassword}
                onChange={(e) => onRegConfirmPasswordChange(e.target.value)}
                className={`${errors?.confirmPassword ? pcInputErrorClass : pcInputClass} pr-10`}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                placeholder="确认密码"
                aria-label="确认密码"
                aria-invalid={Boolean(errors?.confirmPassword)}
                aria-describedby={
                  errors?.confirmPassword ? "auth-confirm-password-error" : undefined
                }
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <AuthFieldError id="auth-confirm-password-error" message={errors?.confirmPassword} />
          </div>
          {agreementCheckbox}
          <AuthFormNotice message={formError} />
          <div>
            <button type="submit" disabled={loading} className={pcBtnClass}>
              {loading ? (
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal" />
              ) : (
                "注册"
              )}
            </button>
          </div>
        </form>
        <div className="mt-6 text-center">
          <button
            onClick={onSwitchToLogin}
            className="inline-flex min-h-11 items-center text-xs tracking-wider text-brand-charcoal/70 transition-colors hover:text-brand-charcoal/90"
          >
            已有账号？返回登录
          </button>
        </div>
      </>
    );
  }

  // Mobile
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between text-xs text-brand-charcoal/55">
        <span>第 {mobileStep === "contact" ? "1" : "2"} 步 / 共 2 步</span>
        <span>{mobileStep === "contact" ? "验证手机号" : "设置登录密码"}</span>
      </div>

      {mobileStep === "contact" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (mobileContactComplete) setMobileStep("password");
          }}
          className="w-full space-y-5"
        >
          <div>
            {/* 姓名后端为 optional，前端不强制必填（与后端对齐） */}
            <input
              type="text"
              value={regName}
              onChange={(e) => onRegNameChange(e.target.value)}
              placeholder="昵称或名字（选填）"
              aria-label="昵称或名字（选填）"
              autoComplete="name"
              className={mobileInputClass}
            />
          </div>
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
                autoComplete="one-time-code"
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
          <button type="submit" disabled={!mobileContactComplete} className={mobileBtnClass}>
            下一步
          </button>
        </form>
      ) : (
        <form onSubmit={onSubmit} className="w-full space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-brand-charcoal/10 px-3 py-2 text-sm">
            <p className="text-brand-charcoal/65">
              注册手机号
              <span className="ml-2 font-medium text-brand-charcoal">
                {regPhone.slice(0, 3)}****{regPhone.slice(-4)}
              </span>
            </p>
            <button
              type="button"
              onClick={() => setMobileStep("contact")}
              disabled={loading}
              className="inline-flex min-h-11 items-center px-2 text-xs text-brand-charcoal/65 hover:text-brand-charcoal disabled:opacity-40"
            >
              修改
            </button>
          </div>
          <div>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regPassword}
                onChange={(e) => onRegPasswordChange(e.target.value)}
                placeholder="密码（8-32位，含大小写字母和数字）"
                aria-label="密码（8-32位，含大小写字母和数字）"
                aria-invalid={Boolean(errors?.password)}
                aria-describedby={errors?.password ? "auth-password-error" : undefined}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                className={`${errors?.password ? mobileInputErrorClass : mobileInputClass} pr-10`}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <AuthFieldError id="auth-password-error" message={errors?.password} />
            <PasswordRulesChecklist password={regPassword} className="mt-1.5" />
          </div>
          <div>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regConfirmPassword}
                onChange={(e) => onRegConfirmPasswordChange(e.target.value)}
                placeholder="确认密码"
                aria-label="确认密码"
                aria-invalid={Boolean(errors?.confirmPassword)}
                aria-describedby={
                  errors?.confirmPassword ? "auth-confirm-password-error" : undefined
                }
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                className={`${errors?.confirmPassword ? mobileInputErrorClass : mobileInputClass} pr-10`}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30"
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <AuthFieldError id="auth-confirm-password-error" message={errors?.confirmPassword} />
          </div>
          {agreementCheckbox}
          <AuthFormNotice message={formError} />
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setMobileStep("contact")}
              disabled={loading}
              className="min-h-12 flex-1 border border-brand-charcoal/25 py-3.5 text-sm font-light tracking-[0.12em] text-brand-charcoal/70 transition-all hover:bg-brand-charcoal/[0.03] disabled:opacity-40"
            >
              上一步
            </button>
            <button type="submit" disabled={loading} className={`${mobileBtnClass} flex-1`}>
              <span className="relative z-10 flex items-center justify-center gap-2">
                {loading ? (
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal" />
                ) : (
                  "立即注册"
                )}
              </span>
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="inline-flex h-11 min-h-11 items-center justify-center text-xs tracking-wide text-brand-charcoal/70 transition-colors hover:text-brand-charcoal/90"
        >
          已有账户？返回登录
        </button>
      </div>
    </div>
  );
}
