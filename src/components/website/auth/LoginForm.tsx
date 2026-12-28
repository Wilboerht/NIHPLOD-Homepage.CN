"use client";

import { m, useReducedMotion } from "framer-motion";
import { Eye, EyeOff, ArrowLeftRight } from "lucide-react";
import {
  pcInputClass,
  pcInputErrorClass,
  pcBtnClass,
  mobileInputClass,
  mobileInputFlexClass,
  mobileInputErrorClass,
  mobileInputErrorFlexClass,
  mobileBtnClass,
  mobileCodeBtnClass,
  mobileLabelClass,
  mobilePasswordToggleClass,
} from "./auth-styles";
import { Checkbox } from "@/components/ui/Checkbox";
import { AuthFieldError, type AuthFieldErrors } from "./AuthFieldError";
import { AuthFormNotice } from "./AuthFormNotice";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

export interface LoginFormProps {
  /** "pc" | "mobile" — 渲染桌面端或移动端布局 */
  variant: "pc" | "mobile";
  /** 表单数据 */
  loginPhone: string;
  loginPassword: string;
  loginCode: string;
  loginMethod: "password" | "code";
  showPassword: boolean;
  loginCodeCountdown: number;
  loginCodeSending: boolean;
  mobileAgreed: boolean;
  agreementShake: number;
  loading: boolean;
  /** 字段级内联错误 */
  errors?: AuthFieldErrors;
  /** 表单级错误（服务端返回），展示在协议勾选下方、提交按钮上方 */
  formError?: string;
  /** 表单顶部成功提示（如重置密码后回到登录） */
  notice?: string;
  /** PoW 求解中（密码登录提交）：登录按钮原位显示「核验中…」 */
  submitVerifying?: boolean;
  /** PoW 求解中（发送登录验证码）：发码按钮原位显示「核验中…」 */
  codeVerifying?: boolean;
  /** Setters */
  onLoginPhoneChange: (v: string) => void;
  onLoginPasswordChange: (v: string) => void;
  onLoginCodeChange: (v: string) => void;
  onShowPasswordToggle: () => void;
  onLoginMethodToggle: () => void;
  onMobileAgreedChange: (v: boolean) => void;
  /** Handlers */
  onSubmit: (e: React.FormEvent) => void;
  onSendLoginCode: () => void;
  onSwitchToRegister: () => void;
  onForgotPassword: () => void;
}

/** 协议勾选组件（PC + 移动端共用；登录/绑定页复用） */
export function AgreementCheckbox({
  id = "login-agreement",
  checked,
  onChange,
  agreementShake,
  disabled = false,
  error,
}: {
  id?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  agreementShake: number;
  disabled?: boolean;
  error?: string;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <div>
      <m.div
        key={agreementShake}
        initial={{ x: 0 }}
        animate={reduceMotion ? { x: 0 } : { x: [-3, 3, -2, 2, 0] }}
        transition={{ duration: 0.28, ease: "easeOut" }}
        className="[--checkbox-size:18px]"
      >
        <Checkbox
          id={id}
          checked={checked}
          onChange={onChange}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          label={
            <span className="text-[12.5px] leading-[1.7] tracking-[0.01em] text-brand-charcoal/70">
              我已阅读并同意
              <a
                href="/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-brand-charcoal/20 underline-offset-2 transition-colors hover:text-brand-charcoal"
              >
                《服务条款》
              </a>
              和
              <a
                href="/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-brand-charcoal/20 underline-offset-2 transition-colors hover:text-brand-charcoal"
              >
                《隐私政策》
              </a>
            </span>
          }
        />
      </m.div>
      <AuthFieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function LoginForm({
  variant,
  loginPhone,
  loginPassword,
  loginCode,
  loginMethod,
  showPassword,
  loginCodeCountdown,
  loginCodeSending,
  mobileAgreed,
  agreementShake,
  loading,
  errors,
  formError,
  notice,
  submitVerifying,
  codeVerifying,
  onLoginPhoneChange,
  onLoginPasswordChange,
  onLoginCodeChange,
  onShowPasswordToggle,
  onLoginMethodToggle,
  onMobileAgreedChange,
  onSubmit,
  onSendLoginCode,
  onSwitchToRegister,
  onForgotPassword,
}: LoginFormProps) {
  const agreed = mobileAgreed;

  if (variant === "pc") {
    return (
      <>
        <form id="pc-login-form" onSubmit={onSubmit} noValidate className="space-y-8">
          <AuthFormNotice message={notice} tone="success" />
          <div>
            <input
              id="pc-login-phone"
              name="phone"
              type="tel"
              inputMode="numeric"
              required
              value={loginPhone}
              onChange={(e) => onLoginPhoneChange(e.target.value.replace(/\D/g, "").slice(0, 11))}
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

          {loginMethod === "code" && (
            <div>
              <div className="relative flex gap-3">
                <input
                  id="pc-login-code"
                  name="code"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={6}
                  value={loginCode}
                  onChange={(e) => onLoginCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className={`${errors?.code ? pcInputErrorClass : pcInputClass} flex-1`}
                  autoComplete="one-time-code"
                  placeholder="验证码"
                  aria-label="验证码"
                  aria-invalid={Boolean(errors?.code)}
                  aria-describedby={errors?.code ? "auth-code-error" : undefined}
                />
                <button
                  type="button"
                  onClick={onSendLoginCode}
                  disabled={loginCodeSending || loginCodeCountdown > 0 || codeVerifying}
                  className="mb-2 shrink-0 self-end border border-brand-charcoal/25 px-4 py-2 text-xs font-light tracking-[0.12em] text-brand-charcoal/80 transition-all hover:bg-brand-charcoal/[0.02] disabled:opacity-30"
                >
                  {codeVerifying
                    ? "核验中…"
                    : loginCodeCountdown > 0
                      ? `${loginCodeCountdown}s`
                      : "获取验证码"}
                </button>
              </div>
              <AuthFieldError id="auth-code-error" message={errors?.code} />
              {!errors?.code && loginCodeCountdown > 0 && (
                <p
                  role="status"
                  aria-live="polite"
                  className="mt-1.5 text-xs tracking-wide text-brand-charcoal/70"
                >
                  {SMS_CODE_REQUEST_ACCEPTED_MESSAGE}
                </p>
              )}
            </div>
          )}

          {loginMethod === "password" && (
            <div>
              <div className="relative">
                <input
                  id="pc-login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  required
                  value={loginPassword}
                  onChange={(e) => onLoginPasswordChange(e.target.value)}
                  className={`${errors?.password ? pcInputErrorClass : pcInputClass} pr-10`}
                  maxLength={128}
                  autoComplete="current-password"
                  placeholder="密码"
                  aria-label="密码"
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
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              <AuthFieldError id="auth-password-error" message={errors?.password} />
            </div>
          )}

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onLoginMethodToggle}
              className="inline-flex min-h-11 items-center gap-1.5 text-xs tracking-wider text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30 focus-visible:ring-offset-2"
            >
              <ArrowLeftRight className="h-3 w-3" strokeWidth={2} />
              {loginMethod === "password" ? "验证码登录" : "密码登录"}
            </button>
            {loginMethod === "password" && (
              <button
                type="button"
                onClick={onForgotPassword}
                className="inline-flex min-h-11 items-center text-xs tracking-wider text-brand-charcoal/70 transition-colors hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30 focus-visible:ring-offset-2"
              >
                忘记密码？
              </button>
            )}
          </div>

          <AgreementCheckbox
            checked={agreed}
            onChange={onMobileAgreedChange}
            agreementShake={agreementShake}
            error={errors?.agreement}
          />
          <AuthFormNotice message={formError} />
        </form>

        <div className="mt-10 flex flex-col gap-6 text-center">
          <button
            type="submit"
            form="pc-login-form"
            disabled={loading || submitVerifying}
            aria-busy={loading || submitVerifying || undefined}
            className={pcBtnClass}
          >
            {submitVerifying ? (
              "核验中…"
            ) : loading ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal"
                />
                <span className="sr-only">登录中…</span>
              </>
            ) : (
              "登录"
            )}
          </button>
        </div>

        <div className="mt-6 flex flex-col items-center gap-3 text-center">
          <button
            type="button"
            onClick={onSwitchToRegister}
            className="inline-flex min-h-11 items-center justify-center border border-[rgba(0,38,62,0.35)] bg-transparent px-6 py-2 text-xs font-light tracking-[0.12em] text-[#00263e]/80 transition-[border-color,color] duration-300 hover:border-[rgba(0,38,62,0.75)] hover:text-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e]"
          >
            还没有账号？立即注册
          </button>
        </div>
      </>
    );
  }

  // Mobile layout
  return (
    <div className="flex flex-col gap-5">
      <form id="mobile-login-form" onSubmit={onSubmit} noValidate className="w-full space-y-4">
        <AuthFormNotice message={notice} tone="success" />
        <div>
          <label htmlFor="mobile-login-phone" className={mobileLabelClass}>
            手机号
          </label>
          <input
            id="mobile-login-phone"
            name="phone"
            type="tel"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="tel"
            required
            value={loginPhone}
            onChange={(e) => onLoginPhoneChange(e.target.value.replace(/\D/g, "").slice(0, 11))}
            maxLength={11}
            placeholder="手机号"
            aria-label="手机号"
            aria-invalid={Boolean(errors?.phone)}
            aria-describedby={errors?.phone ? "auth-phone-error" : undefined}
            className={errors?.phone ? mobileInputErrorClass : mobileInputClass}
          />
          <AuthFieldError id="auth-phone-error" message={errors?.phone} />
        </div>

        {loginMethod === "code" && (
          <div className="animate-fade-scale-in">
            <label htmlFor="mobile-login-code" className={mobileLabelClass}>
              验证码
            </label>
            <div className="flex gap-2">
              <input
                id="mobile-login-code"
                name="code"
                type="text"
                required
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={loginCode}
                onChange={(e) => onLoginCodeChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
                autoComplete="one-time-code"
                placeholder="验证码"
                aria-label="验证码"
                aria-invalid={Boolean(errors?.code)}
                aria-describedby={errors?.code ? "auth-code-error" : undefined}
                className={errors?.code ? mobileInputErrorFlexClass : mobileInputFlexClass}
              />
              <button
                type="button"
                onClick={onSendLoginCode}
                disabled={loginCodeCountdown > 0 || loginCodeSending || codeVerifying}
                className={mobileCodeBtnClass}
              >
                {codeVerifying
                  ? "核验中…"
                  : loginCodeCountdown > 0
                    ? `${loginCodeCountdown}s`
                    : "获取验证码"}
              </button>
            </div>
            <AuthFieldError id="auth-code-error" message={errors?.code} />
            {!errors?.code && loginCodeCountdown > 0 && (
              <p
                role="status"
                aria-live="polite"
                className="mt-1.5 text-[12px] leading-5 text-brand-charcoal-light"
              >
                {SMS_CODE_REQUEST_ACCEPTED_MESSAGE}
              </p>
            )}
          </div>
        )}

        {loginMethod === "password" && (
          <div className="animate-fade-scale-in">
            <label htmlFor="mobile-login-password" className={mobileLabelClass}>
              密码
            </label>
            <div className="relative">
              <input
                id="mobile-login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                value={loginPassword}
                onChange={(e) => onLoginPasswordChange(e.target.value)}
                placeholder="密码"
                aria-label="密码"
                aria-invalid={Boolean(errors?.password)}
                aria-describedby={errors?.password ? "auth-password-error" : undefined}
                className={`${errors?.password ? mobileInputErrorClass : mobileInputClass} pr-11`}
                maxLength={128}
                autoComplete="current-password"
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
          </div>
        )}

        <div className="-mt-1 flex items-center justify-between">
          <button
            type="button"
            onClick={onLoginMethodToggle}
            className={`inline-flex h-11 min-h-11 items-center gap-1.5 text-[12.5px] transition-colors active:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2 ${
              loginMethod === "code"
                ? "text-brand-charcoal"
                : "text-brand-ink-soft hover:text-brand-charcoal"
            }`}
          >
            <ArrowLeftRight className="h-3 w-3" strokeWidth={2} />
            {loginMethod === "password" ? "验证码登录" : "密码登录"}
          </button>
          {loginMethod === "password" && (
            <button
              type="button"
              onClick={onForgotPassword}
              className="inline-flex h-11 min-h-11 items-center text-[12.5px] text-brand-ink-soft transition-colors hover:text-brand-charcoal active:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2"
            >
              找回密码
            </button>
          )}
        </div>

        <AgreementCheckbox
          checked={agreed}
          onChange={onMobileAgreedChange}
          agreementShake={agreementShake}
          error={errors?.agreement}
        />
        <AuthFormNotice message={formError} />
      </form>

      <button
        type="submit"
        form="mobile-login-form"
        disabled={loading || submitVerifying}
        aria-busy={loading || submitVerifying || undefined}
        className={mobileBtnClass}
      >
        {submitVerifying ? (
          "核验中…"
        ) : loading ? (
          <>
            <span
              aria-hidden="true"
              className="h-5 w-5 animate-spin rounded-full border-2 border-[#00263e]/20 border-t-[#00263e]"
            />
            <span className="sr-only">登录中…</span>
          </>
        ) : (
          "立即登录"
        )}
      </button>

      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          onClick={onSwitchToRegister}
          className="inline-flex h-11 min-h-11 items-center justify-center rounded-full text-[13px] text-brand-ink-soft transition-colors hover:text-brand-charcoal active:text-brand-charcoal active:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2"
        >
          还没有账号？
          <span className="ml-1 font-normal text-brand-charcoal">立即注册</span>
        </button>
      </div>
    </div>
  );
}
