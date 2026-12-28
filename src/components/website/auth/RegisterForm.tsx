"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import {
  pcInputClass,
  pcInputErrorClass,
  pcBtnClass,
  mobileInputClass,
  mobileInputFlexClass,
  mobileInputErrorClass,
  mobileInputErrorFlexClass,
  mobileBtnClass,
  mobileSecondaryBtnClass,
  mobileCodeBtnClass,
  mobileLabelClass,
  mobilePasswordToggleClass,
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
  const [stepError, setStepError] = useState<{
    field: "phone" | "code";
    message: string;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const prevStepRef = useRef(mobileStep);
  const mobileSteps = [
    { key: "contact" as const, label: "验证手机号" },
    { key: "password" as const, label: "设置登录密码" },
  ];
  const currentStepIndex = mobileStep === "contact" ? 0 : 1;
  const goToContactStep = () => {
    setStepError(null);
    setMobileStep("contact");
  };
  const handleContactNext = (event: React.FormEvent) => {
    event.preventDefault();
    if (regCodeSending || captchaSolving) return;
    if (!/^1[3-9]\d{9}$/.test(regPhone.trim())) {
      setStepError({ field: "phone", message: "请填写正确的 11 位手机号" });
      document.getElementById("mobile-register-phone")?.focus();
      return;
    }
    if (!/^\d{6}$/.test(regCode)) {
      setStepError({ field: "code", message: "请输入 6 位短信验证码" });
      document.getElementById("mobile-register-code")?.focus();
      return;
    }
    setStepError(null);
    setMobileStep("password");
  };

  useEffect(() => {
    if (prevStepRef.current === mobileStep) return;
    prevStepRef.current = mobileStep;
    rootRef.current?.scrollIntoView?.({ block: "start" });
    const targetId =
      mobileStep === "password" ? "mobile-register-password" : "mobile-register-phone";
    document.getElementById(targetId)?.focus({ preventScroll: true });
  }, [mobileStep]);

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
        <form onSubmit={onSubmit} noValidate className="space-y-8">
          {/* 姓名后端为 optional，前端不强制必填（与后端对齐） */}
          <input
            id="pc-register-name"
            name="name"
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
              id="pc-register-phone"
              name="phone"
              type="tel"
              inputMode="numeric"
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
                id="pc-register-code"
                name="code"
                type="text"
                inputMode="numeric"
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
                disabled={regCodeSending || regCountdown > 0 || captchaSolving}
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
                id="pc-register-password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regPassword}
                onChange={(e) => onRegPasswordChange(e.target.value)}
                className={`${errors?.password ? pcInputErrorClass : pcInputClass} pr-10`}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                placeholder="设置登录密码"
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
                id="pc-register-confirm"
                name="confirmPassword"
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
            <button
              type="submit"
              disabled={loading}
              aria-busy={loading || undefined}
              className={pcBtnClass}
            >
              {loading ? (
                <>
                  <span
                    aria-hidden="true"
                    className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal"
                  />
                  <span className="sr-only">注册中…</span>
                </>
              ) : (
                "注册"
              )}
            </button>
          </div>
        </form>
        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={onSwitchToLogin}
            className="inline-flex min-h-11 items-center text-xs tracking-wider text-brand-charcoal/70 transition-colors hover:text-brand-charcoal/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30 focus-visible:ring-offset-2"
          >
            已有账号？返回登录
          </button>
        </div>
      </>
    );
  }

  // Mobile
  return (
    <div ref={rootRef} className="flex flex-col gap-5">
      <p className="sr-only" role="status" aria-live="polite">
        第 {currentStepIndex + 1} 步，共 2 步：{mobileSteps[currentStepIndex].label}
      </p>
      <ol
        className="grid grid-cols-2 gap-1 rounded-full border border-brand-border/70 bg-brand-surface-warm/45 p-1"
        aria-label="注册进度"
      >
        {mobileSteps.map((step, index) => {
          const active = mobileStep === step.key;
          return (
            <li
              key={step.key}
              aria-current={active ? "step" : undefined}
              className={`flex items-center justify-center gap-1.5 rounded-full py-2 text-[12px] transition-colors ${
                active
                  ? "bg-brand-selected font-medium text-brand-charcoal"
                  : "font-normal text-brand-ink-soft"
              }`}
            >
              <span className="tabular-nums tracking-[0.04em]">0{index + 1}</span>
              {step.label}
            </li>
          );
        })}
      </ol>

      {mobileStep === "contact" ? (
        <form
          noValidate
          onSubmit={handleContactNext}
          className="animate-fade-scale-in w-full space-y-4"
        >
          <div>
            <label htmlFor="mobile-register-name" className={mobileLabelClass}>
              昵称（选填）
            </label>
            {/* 姓名后端为 optional，前端不强制必填（与后端对齐） */}
            <input
              id="mobile-register-name"
              name="name"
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
            <label htmlFor="mobile-register-phone" className={mobileLabelClass}>
              手机号<span className="ml-0.5 text-status-danger-fg">*</span>
            </label>
            <input
              id="mobile-register-phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="tel"
              required
              value={regPhone}
              onChange={(e) => {
                setStepError(null);
                onRegPhoneChange(e.target.value.replace(/\D/g, "").slice(0, 11));
              }}
              maxLength={11}
              placeholder="手机号"
              aria-label="手机号"
              aria-invalid={Boolean(errors?.phone || stepError?.field === "phone")}
              aria-describedby={
                errors?.phone
                  ? "auth-phone-error"
                  : stepError?.field === "phone"
                    ? "register-step-error"
                    : undefined
              }
              className={
                errors?.phone || stepError?.field === "phone"
                  ? mobileInputErrorClass
                  : mobileInputClass
              }
            />
            <AuthFieldError id="auth-phone-error" message={errors?.phone} />
          </div>
          <div>
            <label htmlFor="mobile-register-code" className={mobileLabelClass}>
              验证码<span className="ml-0.5 text-status-danger-fg">*</span>
            </label>
            <div className="flex gap-2">
              <input
                id="mobile-register-code"
                name="code"
                type="text"
                required
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={regCode}
                onChange={(e) => {
                  setStepError(null);
                  onRegCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6));
                }}
                placeholder="验证码"
                aria-label="验证码"
                aria-invalid={Boolean(errors?.code || stepError?.field === "code")}
                aria-describedby={
                  errors?.code
                    ? "auth-code-error"
                    : stepError?.field === "code"
                      ? "register-step-error"
                      : undefined
                }
                autoComplete="one-time-code"
                className={
                  errors?.code || stepError?.field === "code"
                    ? mobileInputErrorFlexClass
                    : mobileInputFlexClass
                }
              />
              <button
                type="button"
                onClick={onSendRegCode}
                disabled={regCodeSending || regCountdown > 0 || captchaSolving}
                className={mobileCodeBtnClass}
              >
                {captchaSolving ? "核验中…" : regCountdown > 0 ? `${regCountdown}s` : "获取验证码"}
              </button>
            </div>
            <AuthFieldError id="auth-code-error" message={errors?.code} />
            {!errors?.code && regCountdown > 0 && (
              <p
                role="status"
                aria-live="polite"
                className="mt-1.5 text-[12px] leading-5 text-brand-charcoal-light"
              >
                {SMS_CODE_REQUEST_ACCEPTED_MESSAGE}
              </p>
            )}
          </div>
          {stepError && (
            <p
              id="register-step-error"
              role="alert"
              className="flex items-start gap-2.5 rounded-[14px] border border-status-danger-line/70 bg-status-danger-soft/70 p-3 text-[13px] leading-[1.7] text-status-danger-fg"
            >
              {stepError.message}
            </p>
          )}
          <button
            type="submit"
            disabled={regCodeSending || captchaSolving}
            aria-busy={regCodeSending || captchaSolving || undefined}
            className={mobileBtnClass}
          >
            {regCodeSending || captchaSolving ? "核验中…" : "下一步"}
          </button>
        </form>
      ) : (
        <form onSubmit={onSubmit} noValidate className="animate-fade-scale-in w-full space-y-4">
          <div className="flex items-center gap-2.5 rounded-[14px] border border-brand-border/70 bg-brand-surface-warm/45 px-3.5 py-2 text-[13px]">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-charcoal/[0.06] text-brand-charcoal/75">
              <Check className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
            </span>
            <p className="min-w-0 flex-1 text-brand-charcoal-light">
              已验证手机号
              <span className="ml-2 font-normal tabular-nums text-brand-charcoal">
                {regPhone.slice(0, 3)}****{regPhone.slice(-4)}
              </span>
            </p>
            <button
              type="button"
              onClick={goToContactStep}
              disabled={loading}
              className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-brand-charcoal-light transition-colors hover:text-brand-charcoal disabled:opacity-40"
            >
              修改
            </button>
          </div>
          <div>
            <label htmlFor="mobile-register-password" className={mobileLabelClass}>
              登录密码<span className="ml-0.5 text-status-danger-fg">*</span>
            </label>
            <div className="relative">
              <input
                id="mobile-register-password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={PASSWORD_MIN_LENGTH}
                value={regPassword}
                onChange={(e) => onRegPasswordChange(e.target.value)}
                placeholder="设置登录密码"
                aria-label="密码（8-32位，含大小写字母和数字）"
                aria-invalid={Boolean(errors?.password)}
                aria-describedby={errors?.password ? "auth-password-error" : undefined}
                maxLength={PASSWORD_MAX_LENGTH}
                autoComplete="new-password"
                className={`${errors?.password ? mobileInputErrorClass : mobileInputClass} pr-11`}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className={mobilePasswordToggleClass}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <AuthFieldError id="auth-password-error" message={errors?.password} />
            <PasswordRulesChecklist password={regPassword} className="mt-1.5" />
          </div>
          <div>
            <label htmlFor="mobile-register-confirm" className={mobileLabelClass}>
              确认密码<span className="ml-0.5 text-status-danger-fg">*</span>
            </label>
            <div className="relative">
              <input
                id="mobile-register-confirm"
                name="confirmPassword"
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
                className={`${errors?.confirmPassword ? mobileInputErrorClass : mobileInputClass} pr-11`}
              />
              <button
                type="button"
                onClick={onShowPasswordToggle}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                aria-pressed={showPassword}
                className={mobilePasswordToggleClass}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <AuthFieldError id="auth-confirm-password-error" message={errors?.confirmPassword} />
          </div>
          {agreementCheckbox}
          <AuthFormNotice message={formError} />
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={goToContactStep}
              disabled={loading}
              className={`${mobileSecondaryBtnClass} flex-1`}
            >
              上一步
            </button>
            <button
              type="submit"
              disabled={loading}
              aria-busy={loading || undefined}
              className={`${mobileBtnClass} flex-1`}
            >
              {loading ? (
                <>
                  <span
                    aria-hidden="true"
                    className="h-5 w-5 animate-spin rounded-full border-2 border-[#00263e]/20 border-t-[#00263e]"
                  />
                  <span className="sr-only">注册中…</span>
                </>
              ) : (
                "立即注册"
              )}
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="inline-flex h-11 min-h-11 items-center justify-center rounded-full text-[13px] text-brand-ink-soft transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2"
        >
          已有账号？
          <span className="ml-1 font-normal text-brand-charcoal">返回登录</span>
        </button>
      </div>
    </div>
  );
}
