"use client";

import { useState, FormEvent, useEffect, useCallback, useRef } from "react";
import { useMounted } from "@/hooks/useMounted";
import { useSearchParams, useRouter } from "next/navigation";
import { Eye, EyeOff, AlertCircle, ArrowLeft, Check, ShieldCheck } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { OtpInput, type OtpInputHandle, type OtpInputStatus } from "@/components/ui/OtpInput";
import { apiPost, ApiError, getErrorDataFlag } from "@/lib/api-client";
import { Alert } from "@/components/admin";

interface FormErrors {
  email?: string;
  password?: string;
  newPassword?: string;
  confirmNewPassword?: string;
  totpCode?: string;
}

/** 两步式登录：账号密码 → 二次验证 */
type AuthStep = "credentials" | "totp";
/** 步骤过渡阶段：淡出当前卡片 → 切换内容（不可见）→ 淡入新卡片 */
type StepPhase = "idle" | "leaving" | "entering";

function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export default function LoginPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawRedirect = searchParams.get("redirect");
  const redirectTo =
    rawRedirect &&
    (rawRedirect.startsWith("/admin/") || rawRedirect === "/admin" || rawRedirect === "/")
      ? rawRedirect
      : "/admin";
  const passwordChanged = searchParams.get("passwordChanged") === "1";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordChangeRequired, setPasswordChangeRequired] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [step, setStep] = useState<AuthStep>("credentials");
  const [stepPhase, setStepPhase] = useState<StepPhase>("idle");

  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FormErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [loginSuccess, setLoginSuccess] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  // 二次验证：默认 6 位 OTP 格子，备用码/恢复码切换为自由输入
  const [totpMode, setTotpMode] = useState<"otp" | "backup">("otp");
  const [totpStatus, setTotpStatus] = useState<OtpInputStatus>("idle");
  // 账户锁定/限流冷却倒计时（秒），大于 0 时禁止再次提交
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  // 挂载动画（useMounted 提供 hydration 守卫，避免 effect 内同步 setState）
  const mounted = useMounted();
  const formRef = useRef<HTMLFormElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const totpInputRef = useRef<HTMLInputElement>(null);
  const otpInputRef = useRef<OtpInputHandle>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const otpResetTimerRef = useRef<number | null>(null);
  const stepTransitionTimerRef = useRef<number | null>(null);
  const submittingRef = useRef(false);

  // 冷却倒计时
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldownSeconds]);

  // 清理成功跳转/验证码错误重置/步骤过渡定时器
  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) window.clearTimeout(redirectTimerRef.current);
      if (otpResetTimerRef.current) window.clearTimeout(otpResetTimerRef.current);
      if (stepTransitionTimerRef.current) window.clearTimeout(stepTransitionTimerRef.current);
    };
  }, []);

  /** 从服务端错误信息中解析"请 N 分钟后再试"，命中则启动冷却 */
  const startCooldownFromMessage = useCallback((message: string) => {
    const match = message.match(/(\d+)\s*分钟后再试/);
    if (match) {
      setCooldownSeconds(Number(match[1]) * 60);
    }
  }, []);

  /** 登录失败时轻微抖动表单，尊重系统减少动态效果偏好 */
  const shakeForm = useCallback(() => {
    const form = formRef.current;
    if (!form || typeof form.animate !== "function") return;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    form.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-6px)" },
        { transform: "translateX(5px)" },
        { transform: "translateX(-3px)" },
        { transform: "translateX(2px)" },
        { transform: "translateX(0)" },
      ],
      { duration: 420, easing: "ease-in-out" }
    );
  }, []);

  /**
   * 步骤切换：先淡出当前卡片，在不可见时替换内容，再淡入下一步。
   * 尊重系统减少动态效果偏好，此时直接切换。
   */
  const switchStep = useCallback((nextStep: AuthStep) => {
    if (stepTransitionTimerRef.current) {
      window.clearTimeout(stepTransitionTimerRef.current);
      stepTransitionTimerRef.current = null;
    }

    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduceMotion) {
      setStep(nextStep);
      setStepPhase("idle");
      requestAnimationFrame(() => {
        if (nextStep === "credentials") emailInputRef.current?.focus({ preventScroll: true });
      });
      return;
    }

    setStepPhase("leaving");
    stepTransitionTimerRef.current = window.setTimeout(() => {
      stepTransitionTimerRef.current = null;
      setStep(nextStep);
      setStepPhase("entering");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setStepPhase("idle"));
        if (nextStep === "credentials") emailInputRef.current?.focus({ preventScroll: true });
      });
    }, 180);
  }, []);

  const validateForm = useCallback(
    (codeOverride?: string): boolean => {
      const errors: FormErrors = {};

      if (!email.trim()) {
        errors.email = "请输入邮箱地址";
      } else if (!validateEmail(email)) {
        errors.email = "请输入有效的邮箱地址";
      }

      if (!password) {
        errors.password = "请输入密码";
      }

      if (step === "credentials" && passwordChangeRequired) {
        if (!newPassword) {
          errors.newPassword = "请输入新密码";
        } else if (newPassword.length < 8) {
          errors.newPassword = "新密码至少需要 8 位";
        } else if (newPassword === password) {
          errors.newPassword = "新密码不能与当前密码相同";
        }
        if (!confirmNewPassword) {
          errors.confirmNewPassword = "请再次输入新密码";
        } else if (confirmNewPassword !== newPassword) {
          errors.confirmNewPassword = "两次输入的新密码不一致";
        }
      }

      if (step === "totp") {
        const code = (codeOverride ?? totpCode).trim();
        if (totpMode === "otp") {
          if (!/^\d{6}$/.test(code)) errors.totpCode = "请输入 6 位动态验证码";
        } else if (code.length < 6) {
          errors.totpCode = "请输入备用码或恢复码";
        }
      }

      setFieldErrors(errors);
      return Object.keys(errors).length === 0;
    },
    [
      email,
      password,
      passwordChangeRequired,
      newPassword,
      confirmNewPassword,
      step,
      totpCode,
      totpMode,
    ]
  );

  const submitLogin = useCallback(
    async (codeOverride?: string) => {
      if (submittingRef.current || loginSuccess || cooldownSeconds > 0) return;
      // 淡出阶段禁止再次提交，避免账号密码卡片在退场时重复请求
      if (stepPhase === "leaving") return;
      if (otpResetTimerRef.current) {
        window.clearTimeout(otpResetTimerRef.current);
        otpResetTimerRef.current = null;
      }
      setError("");
      setFieldErrors({});

      if (!validateForm(codeOverride)) {
        shakeForm();
        return;
      }

      const code = (codeOverride ?? totpCode).trim();
      const isTotpStep = step === "totp";
      // 强制改密会延迟到 TOTP 校验通过后才提交，因此第二步仍需携带新密码；
      // 密码字段保持初始/临时密码，直到服务端确认改密成功。
      const submittedNewPassword = passwordChangeRequired ? newPassword : undefined;

      submittingRef.current = true;
      setIsLoading(true);
      if (isTotpStep) setTotpStatus("loading");

      try {
        const data = await apiPost<{ totpSetupRequired?: boolean; passwordChanged?: boolean }>(
          "/api/admin/login",
          {
            email,
            password,
            ...(submittedNewPassword ? { newPassword: submittedNewPassword } : {}),
            ...(code ? { totpCode: code } : {}),
          }
        );
        if (submittedNewPassword && (data.passwordChanged || !data.totpSetupRequired)) {
          setPassword(submittedNewPassword);
          setPasswordChangeRequired(false);
          setNewPassword("");
          setConfirmNewPassword("");
        }
        if (data.totpSetupRequired) {
          // 站内跳转走客户端路由；末尾的 redirectTo 仍用 window.location 以支持站外绝对地址
          router.push("/admin-login/totp-recovery");
          return;
        }
        if (isTotpStep) setTotpStatus("success");
        setLoginSuccess(true);
        // 使用 window.location.href 而不用 router.push，确保是 top-level 导航；
        // 浏览器会带上 SameSite=Strict 的 admin_token Cookie，避免 middleware 拦截。
        // 先让「登录成功」状态被看到，再做跳转。
        redirectTimerRef.current = window.setTimeout(() => {
          window.location.href = redirectTo;
        }, 650);
      } catch (err) {
        const message = err instanceof Error ? err.message : "登录失败，请稍后重试";
        // ACCOUNT_LOCKED / 限流时后端会返回"请 N 分钟后重试"，启动按钮冷却
        startCooldownFromMessage(message);
        const passwordChanged = err instanceof ApiError && getErrorDataFlag(err, "passwordChanged");
        if (submittedNewPassword && passwordChanged) {
          setPassword(submittedNewPassword);
          setPasswordChangeRequired(false);
          setNewPassword("");
          setConfirmNewPassword("");
        } else if (err instanceof ApiError && err.code === "PASSWORD_CHANGE_REQUIRED") {
          setPasswordChangeRequired(true);
        }
        const needsTotp =
          err instanceof ApiError &&
          (err.code === "TOTP_REQUIRED" ||
            err.code === "TOTP_INVALID" ||
            err.code === "TOTP_RATE_LIMITED" ||
            getErrorDataFlag(err, "totpRequired"));

        if (needsTotp && !isTotpStep) {
          // 密码校验通过，淡出第一步并进入二次验证步骤。
          // TOTP_REQUIRED 只是流程推进，不作为错误提示；恢复码/限流等需明确告知。
          const recoveryRequired =
            err instanceof ApiError && getErrorDataFlag(err, "recoveryRequired");
          setTotpCode("");
          setTotpStatus("idle");
          setFieldErrors({});
          setError(err instanceof ApiError && err.code === "TOTP_REQUIRED" ? "" : message);
          if (recoveryRequired) setTotpMode("backup");
          switchStep("totp");
          return;
        }

        if (needsTotp) {
          // TOTP 错误保持第二步，清空输入并聚焦便于重试，
          // 否则用户输错一次就要重新走一遍账号密码。
          setTotpCode("");
          setError(message);
          if (totpMode === "otp") {
            setTotpStatus("error");
            if (otpResetTimerRef.current) window.clearTimeout(otpResetTimerRef.current);
            otpResetTimerRef.current = window.setTimeout(() => {
              setTotpStatus("idle");
              otpInputRef.current?.focus();
            }, 700);
          } else {
            setTotpStatus("idle");
            requestAnimationFrame(() => totpInputRef.current?.focus());
          }
          return;
        }
        setTotpStatus("idle");
        setError(message);
        shakeForm();
      } finally {
        submittingRef.current = false;
        setIsLoading(false);
      }
    },
    [
      cooldownSeconds,
      email,
      loginSuccess,
      password,
      passwordChangeRequired,
      newPassword,
      redirectTo,
      router,
      shakeForm,
      startCooldownFromMessage,
      step,
      stepPhase,
      switchStep,
      totpCode,
      totpMode,
      validateForm,
    ]
  );

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      void submitLogin();
    },
    [submitLogin]
  );

  const handleEmailChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setEmail(e.target.value);
      if (passwordChangeRequired) {
        setPasswordChangeRequired(false);
        setNewPassword("");
        setConfirmNewPassword("");
      }
      if (fieldErrors.email) {
        setFieldErrors((prev) => ({ ...prev, email: undefined }));
      }
      if (error) setError("");
    },
    [error, fieldErrors.email, passwordChangeRequired]
  );

  const handlePasswordChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setPassword(e.target.value);
      if (fieldErrors.password) {
        setFieldErrors((prev) => ({ ...prev, password: undefined }));
      }
      if (error) setError("");
    },
    [error, fieldErrors.password]
  );

  const handlePasswordKey = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    setCapsLockOn(event.getModifierState?.("CapsLock") ?? false);
  }, []);

  const handleTOTPChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (otpResetTimerRef.current) {
        window.clearTimeout(otpResetTimerRef.current);
        otpResetTimerRef.current = null;
      }
      // 允许字母数字：备用码为 16 位 hex，恢复码可能更长
      const value = e.target.value.replace(/[^0-9A-Za-z]/g, "").slice(0, 64);
      setTotpCode(value);
      setTotpStatus("idle");
      if (fieldErrors.totpCode) {
        setFieldErrors((prev) => ({ ...prev, totpCode: undefined }));
      }
      if (error) setError("");
    },
    [error, fieldErrors.totpCode]
  );

  /** 6 位动态验证码：输入满自动提交 */
  const handleOtpChange = useCallback(
    (value: string) => {
      if (otpResetTimerRef.current) {
        window.clearTimeout(otpResetTimerRef.current);
        otpResetTimerRef.current = null;
      }
      setTotpCode(value);
      setTotpStatus("idle");
      if (fieldErrors.totpCode) {
        setFieldErrors((prev) => ({ ...prev, totpCode: undefined }));
      }
      if (error) setError("");
    },
    [error, fieldErrors.totpCode]
  );

  const handleOtpComplete = useCallback(
    (code: string) => {
      void submitLogin(code);
    },
    [submitLogin]
  );

  const switchTOTPMode = useCallback(() => {
    const next = totpMode === "otp" ? "backup" : "otp";
    if (otpResetTimerRef.current) {
      window.clearTimeout(otpResetTimerRef.current);
      otpResetTimerRef.current = null;
    }
    setTotpMode(next);
    setTotpCode("");
    setTotpStatus("idle");
    setError("");
    setFieldErrors((prev) => ({ ...prev, totpCode: undefined }));
    requestAnimationFrame(() => {
      if (next === "backup") totpInputRef.current?.focus();
      else otpInputRef.current?.focus();
    });
  }, [totpMode]);

  /** 返回第一步修改账号/密码，保留已填写内容 */
  const handleBackToCredentials = useCallback(() => {
    if (isLoading || loginSuccess) return;
    if (otpResetTimerRef.current) {
      window.clearTimeout(otpResetTimerRef.current);
      otpResetTimerRef.current = null;
    }
    setTotpCode("");
    setTotpStatus("idle");
    setFieldErrors({});
    setError("");
    switchStep("credentials");
  }, [isLoading, loginSuccess, switchStep]);

  return (
    <div className="admin-theme admin-auth relative flex min-h-dvh flex-col bg-surface-page">
      <main className="relative flex flex-1 items-center justify-center px-4 py-10">
        <div
          className={cn(
            "flex w-full max-w-sm flex-col gap-6 transition-all duration-slow",
            mounted ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"
          )}
        >
          <div className="flex flex-col items-center gap-5 text-center">
            <h1 id="admin-login-title" className="sr-only">
              登录 NIHPLOD SSO
            </h1>
            <Link
              href="/"
              aria-label="NIHPLOD SSO，返回官网首页"
              className="flex items-center gap-2.5 rounded-control text-ink transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-4"
            >
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                width={132}
                height={37}
                className="h-8 w-auto object-contain"
                priority
              />
              <span aria-hidden="true" className="h-4 w-px bg-line-strong" />
              <span className="whitespace-nowrap text-sm font-medium text-ink-secondary">SSO</span>
            </Link>
            <p className="text-sm text-ink-muted">使用统一账号登录</p>
          </div>

          {passwordChanged && (
            <Alert tone="success" density="md">
              密码已修改，请使用新密码重新登录。
            </Alert>
          )}

          {/* 表单卡片：两步式登录，步骤切换时整卡淡出 → 替换内容 → 淡入 */}
          <form
            ref={formRef}
            onSubmit={handleSubmit}
            noValidate
            aria-labelledby="admin-login-title"
            className={cn(
              "flex flex-col gap-4 rounded-card border border-line bg-surface p-6 shadow-hairline transition-all focus-within:border-brand-primary/25 motion-reduce:transition-none",
              stepPhase === "leaving" && "-translate-y-1.5 opacity-0 duration-fast ease-standard",
              stepPhase === "entering" && "translate-y-2.5 opacity-0 duration-0",
              stepPhase === "idle" && "translate-y-0 opacity-100 duration-base ease-standard"
            )}
          >
            {step === "totp" ? (
              <>
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-ink/80">
                      <ShieldCheck className="h-4 w-4 text-brand-primary" aria-hidden="true" />
                      二次验证
                      <span className="text-xs font-normal text-ink-muted">第 2 步 / 共 2 步</span>
                    </span>
                    <button
                      type="button"
                      onClick={switchTOTPMode}
                      disabled={isLoading || loginSuccess}
                      className="text-xs font-medium text-brand-primary underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {totpMode === "otp" ? "使用备用码 / 恢复码" : "使用动态验证码"}
                    </button>
                  </div>
                  <p className="text-xs text-ink-muted">
                    已确认账号 <span className="font-medium text-ink-secondary">{email}</span>，
                    {totpMode === "otp"
                      ? "请输入验证器 App 中当前显示的 6 位动态验证码。"
                      : "请输入备用码或管理员签发的恢复码。"}
                  </p>
                </div>

                {totpMode === "otp" ? (
                  <>
                    <OtpInput
                      ref={otpInputRef}
                      value={totpCode}
                      onChange={handleOtpChange}
                      onComplete={handleOtpComplete}
                      status={totpStatus}
                      disabled={isLoading || loginSuccess}
                      autoFocus
                      ariaLabel="6 位动态验证码"
                    />
                    {fieldErrors.totpCode ? (
                      <p role="alert" className="text-sm text-status-danger-fg">
                        {fieldErrors.totpCode}
                      </p>
                    ) : (
                      <p className="text-xs text-ink-muted">填满 6 位后自动验证。</p>
                    )}
                  </>
                ) : (
                  <Input
                    id="totpCode"
                    ref={totpInputRef}
                    label="备用码 / 恢复码"
                    type="text"
                    inputMode="text"
                    value={totpCode}
                    onChange={handleTOTPChange}
                    required
                    autoComplete="one-time-code"
                    disabled={isLoading || loginSuccess}
                    maxLength={64}
                    placeholder="请输入备用码或恢复码"
                    error={fieldErrors.totpCode}
                    autoFocus
                    className="tracking-[0.3em] placeholder:tracking-normal"
                  />
                )}
              </>
            ) : (
              <>
                <Input
                  id="email"
                  ref={emailInputRef}
                  label="邮箱地址"
                  type="email"
                  value={email}
                  onChange={handleEmailChange}
                  required
                  autoComplete="email"
                  disabled={isLoading || loginSuccess}
                  placeholder="name@example.com"
                  error={fieldErrors.email}
                />

                <Input
                  id="password"
                  label="密码"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={handlePasswordChange}
                  onKeyDown={handlePasswordKey}
                  onKeyUp={handlePasswordKey}
                  onBlur={() => setCapsLockOn(false)}
                  required
                  autoComplete="current-password"
                  disabled={isLoading || loginSuccess}
                  minLength={8}
                  placeholder="请输入密码"
                  error={fieldErrors.password}
                  hint={capsLockOn ? "大写锁定已开启" : undefined}
                  rightElement={
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="flex h-9 w-9 items-center justify-center rounded-control text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
                      aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  }
                />

                {passwordChangeRequired && (
                  <>
                    <Alert tone="warning" density="sm">
                      首次登录或密码被重置后，必须先设置新密码才能继续登录。
                    </Alert>
                    <Input
                      id="newPassword"
                      label="新密码"
                      type="password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (fieldErrors.newPassword) {
                          setFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                        }
                        if (error) setError("");
                      }}
                      required
                      autoComplete="new-password"
                      disabled={isLoading || loginSuccess}
                      minLength={8}
                      placeholder="请输入新密码"
                      error={fieldErrors.newPassword}
                    />
                    <Input
                      id="confirmNewPassword"
                      label="确认新密码"
                      type="password"
                      value={confirmNewPassword}
                      onChange={(e) => {
                        setConfirmNewPassword(e.target.value);
                        if (fieldErrors.confirmNewPassword) {
                          setFieldErrors((prev) => ({
                            ...prev,
                            confirmNewPassword: undefined,
                          }));
                        }
                        if (error) setError("");
                      }}
                      required
                      autoComplete="new-password"
                      disabled={isLoading || loginSuccess}
                      minLength={8}
                      placeholder="请再次输入新密码"
                      error={fieldErrors.confirmNewPassword}
                    />
                  </>
                )}
              </>
            )}

            {/* 错误提示 */}
            {error && (
              <Alert tone="danger" density="sm" icon={<AlertCircle />}>
                {error}
              </Alert>
            )}

            <span className="sr-only" aria-live="polite">
              {loginSuccess
                ? "登录成功，正在跳转"
                : isLoading
                  ? step === "totp"
                    ? "正在验证二次验证码"
                    : "正在登录"
                  : ""}
            </span>

            {/* 登录按钮：加载 → 成功状态，成功后短暂停留再跳转 */}
            <Button
              type="submit"
              loading={isLoading && !loginSuccess}
              disabled={cooldownSeconds > 0 || stepPhase === "leaving"}
              leftIcon={loginSuccess ? <Check className="h-4 w-4" /> : undefined}
              className={cn(
                "w-full",
                loginSuccess &&
                  "pointer-events-none bg-status-success-fg hover:bg-status-success-strong"
              )}
            >
              {loginSuccess
                ? "登录成功"
                : isLoading
                  ? step === "totp"
                    ? "验证中..."
                    : "登录中..."
                  : cooldownSeconds > 0
                    ? `请 ${Math.ceil(cooldownSeconds / 60)} 分钟后再试（${String(Math.floor(cooldownSeconds / 60)).padStart(2, "0")}:${String(cooldownSeconds % 60).padStart(2, "0")}）`
                    : step === "totp"
                      ? "验证并登录"
                      : passwordChangeRequired
                        ? "修改密码并继续"
                        : "登录"}
            </Button>

            {step === "totp" && !loginSuccess ? (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-ink-muted">
                <button
                  type="button"
                  onClick={handleBackToCredentials}
                  disabled={isLoading}
                  className="inline-flex items-center gap-1 font-medium text-brand-primary underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  返回上一步
                </button>
                <span>丢失验证器？请联系信息技术部重置</span>
              </div>
            ) : (
              <p className="text-center text-xs text-ink-muted">
                忘记密码或丢失验证器？请联系信息技术部重置
              </p>
            )}
          </form>
        </div>
      </main>

      {/* 页脚 */}
      <footer className="flex flex-col items-center gap-1 px-4 pb-[calc(1.5rem_+_env(safe-area-inset-bottom,0px))] sm:px-6">
        <p className="text-xs text-ink-muted">
          &copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs tracking-normal text-ink-muted">
          <Link
            href="https://beian.miit.gov.cn/"
            target="_blank"
            className="transition-colors hover:text-brand-primary"
          >
            沪ICP备2026014764号-1
          </Link>
          <span className="text-ink-faint">|</span>
          <Link
            href="http://www.beian.gov.cn/portal/registerSystemInfo"
            target="_blank"
            className="flex items-center gap-1 transition-colors hover:text-brand-primary"
          >
            <Image
              src="/images/beian.webp"
              alt="备案图标"
              width={12}
              height={12}
              className="shrink-0 opacity-60"
            />
            <span>沪公网安备31010702010178号</span>
          </Link>
        </div>
      </footer>
    </div>
  );
}
