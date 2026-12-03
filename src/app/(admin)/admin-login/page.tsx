"use client";

import { useState, FormEvent, useEffect, useCallback, useRef } from "react";
import { useMounted } from "@/hooks/useMounted";
import { useSearchParams } from "next/navigation";
import {
  Eye,
  EyeOff,
  AlertCircle,
  Check,
  ChevronDown,
  ExternalLink,
  Lock,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { OtpInput, type OtpInputHandle, type OtpInputStatus } from "@/components/ui/OtpInput";
import { apiPost, ApiError, getErrorDataFlag } from "@/lib/api-client";

interface FormErrors {
  email?: string;
  password?: string;
  totpCode?: string;
}

function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export default function LoginPage() {
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const redirectTo =
    rawRedirect &&
    (rawRedirect.startsWith("/admin/") || rawRedirect === "/admin" || rawRedirect === "/")
      ? rawRedirect
      : "/admin";
  const passwordChanged = searchParams.get("passwordChanged") === "1";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);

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
  const [breadcrumbOpen, setBreadcrumbOpen] = useState(false);
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const totpInputRef = useRef<HTMLInputElement>(null);
  const otpInputRef = useRef<OtpInputHandle>(null);
  const redirectTimerRef = useRef<number | null>(null);
  const otpResetTimerRef = useRef<number | null>(null);
  const submittingRef = useRef(false);

  // 冷却倒计时
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldownSeconds]);

  // 清理成功跳转/验证码错误重置定时器
  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) window.clearTimeout(redirectTimerRef.current);
      if (otpResetTimerRef.current) window.clearTimeout(otpResetTimerRef.current);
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

  // 面包屑下拉：点击外部关闭 + Escape 关闭
  useEffect(() => {
    if (!breadcrumbOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (breadcrumbRef.current && !breadcrumbRef.current.contains(e.target as Node)) {
        setBreadcrumbOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBreadcrumbOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [breadcrumbOpen]);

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

      if (totpRequired) {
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
    [email, password, totpCode, totpMode, totpRequired]
  );

  const submitLogin = useCallback(
    async (codeOverride?: string) => {
      if (submittingRef.current || loginSuccess || cooldownSeconds > 0) return;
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
      const isTotpStep = totpRequired;

      submittingRef.current = true;
      setIsLoading(true);
      if (isTotpStep) setTotpStatus("loading");

      try {
        const data = await apiPost<{ totpSetupRequired?: boolean }>("/api/admin/login", {
          email,
          password,
          ...(code ? { totpCode: code } : {}),
        });
        if (data.totpSetupRequired) {
          window.location.href = "/admin-login/totp-recovery";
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
        const message = err instanceof Error ? err.message : "网络错误，请检查网络连接";
        // ACCOUNT_LOCKED / 限流时服务端会返回"请 N 分钟后再试"，启动按钮冷却
        startCooldownFromMessage(message);
        // TOTP_REQUIRED / TOTP_INVALID / TOTP_RATE_LIMITED 均保持验证码输入框展开，
        // 否则用户输错一次就要重填邮箱密码；清空输入并聚焦便于重试。
        const needsTotp =
          err instanceof ApiError &&
          (err.code === "TOTP_REQUIRED" ||
            err.code === "TOTP_INVALID" ||
            err.code === "TOTP_RATE_LIMITED" ||
            getErrorDataFlag(err, "totpRequired"));
        if (needsTotp) {
          setTotpRequired(true);
          setTotpCode("");
          setError(message);
          if (isTotpStep && totpMode === "otp") {
            setTotpStatus("error");
            if (otpResetTimerRef.current) window.clearTimeout(otpResetTimerRef.current);
            otpResetTimerRef.current = window.setTimeout(() => {
              setTotpStatus("idle");
              otpInputRef.current?.focus();
            }, 700);
          } else {
            setTotpStatus("idle");
            requestAnimationFrame(() => {
              if (totpMode === "otp") otpInputRef.current?.focus();
              else totpInputRef.current?.focus();
            });
          }
          return;
        }
        setTotpRequired(false);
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
      redirectTo,
      shakeForm,
      startCooldownFromMessage,
      totpCode,
      totpMode,
      totpRequired,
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
      if (fieldErrors.email) {
        setFieldErrors((prev) => ({ ...prev, email: undefined }));
      }
      if (error) setError("");
    },
    [error, fieldErrors.email]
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

  return (
    <div className="admin-theme admin-auth relative flex min-h-dvh flex-col bg-white">
      {/* 顶部轻量品牌渐变，聚焦登录卡片 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-surface-muted to-transparent"
      />
      {/* 主体：居中卡片 */}
      <main className="relative flex flex-1 items-center justify-center px-4 py-8">
        <div
          className={cn(
            "flex w-full max-w-sm flex-col gap-6 transition-all duration-slow",
            mounted ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"
          )}
        >
          {/* 标题区：锁形徽章 + 管理面板 */}
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface-muted">
              <Lock className="h-5 w-5 text-ink-muted" />
            </div>
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight text-ink">管理面板</h1>
              <p className="text-sm text-ink-muted">请输入您的管理账号</p>
            </div>
          </div>

          {passwordChanged && (
            <div
              role="status"
              className="rounded-lg border border-status-success-line bg-status-success-soft px-4 py-3 text-sm text-status-success-strong"
            >
              密码已修改，请使用新密码重新登录。
            </div>
          )}

          {/* 表单卡片 */}
          <form
            ref={formRef}
            onSubmit={handleSubmit}
            noValidate
            className="flex flex-col gap-4 rounded-card border border-line bg-white p-6 transition-shadow focus-within:border-brand-primary/25 focus-within:shadow-popover"
          >
            <Input
              id="email"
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
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-muted hover:text-brand-charcoal/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary"
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              }
            />

            {totpRequired && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-brand-charcoal/80">
                    二次验证
                    <span className="ml-1.5 text-xs font-normal text-ink-muted">
                      第 2 步 / 共 2 步
                    </span>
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
                      <p className="text-xs text-ink-muted">
                        打开验证器 App 输入当前 6 位验证码，填满后自动验证。
                      </p>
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
              </div>
            )}

            {/* 错误提示 */}
            {error && (
              <div
                role="alert"
                aria-live="polite"
                className="flex items-center gap-2 rounded-lg border border-status-danger-line bg-status-danger-soft px-4 py-3 text-xs text-status-danger-fg"
              >
                <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <span className="sr-only" aria-live="polite">
              {loginSuccess ? "登录成功，正在进入管理面板" : isLoading ? "正在登录" : ""}
            </span>

            {/* 登录按钮：加载 → 成功状态，成功后短暂停留再跳转 */}
            <Button
              type="submit"
              loading={isLoading && !loginSuccess}
              disabled={cooldownSeconds > 0}
              leftIcon={loginSuccess ? <Check className="h-4 w-4" /> : undefined}
              className={cn(
                "w-full",
                loginSuccess && "pointer-events-none bg-status-success-fg hover:bg-status-success-strong"
              )}
            >
              {loginSuccess
                ? "登录成功"
                : isLoading
                  ? totpRequired
                    ? "验证中..."
                    : "登录中..."
                  : cooldownSeconds > 0
                    ? `请 ${Math.ceil(cooldownSeconds / 60)} 分钟后再试（${String(Math.floor(cooldownSeconds / 60)).padStart(2, "0")}:${String(cooldownSeconds % 60).padStart(2, "0")}）`
                    : totpRequired
                      ? "验证并登录"
                      : "登录"}
            </Button>

            {/* 找回指引 */}
            <p className="text-center text-xs text-ink-muted">
              忘记密码或丢失验证器？请联系超级管理员重置
            </p>
          </form>

          {/* 子站切换（面包屑下拉） */}
          <div className="flex items-center justify-center gap-2 text-xs text-ink-muted">
            <Link href="/" className="transition-colors hover:text-brand-charcoal/70">
              首页
            </Link>
            <span className="text-ink-muted">/</span>
            <div className="relative" ref={breadcrumbRef}>
              <button
                onClick={() => setBreadcrumbOpen((v) => !v)}
                className="flex cursor-pointer items-center gap-1 border-none bg-transparent p-0 font-medium text-brand-charcoal/70 transition-colors hover:text-brand-charcoal"
              >
                后台登录（官网）
                <ChevronDown
                  className={cn(
                    "h-3 w-3 transition-transform duration-base",
                    breadcrumbOpen && "rotate-180"
                  )}
                />
              </button>
              {breadcrumbOpen && (
                <div className="absolute bottom-full left-1/2 z-30 mb-2 flex -translate-x-1/2 flex-col gap-2 whitespace-nowrap rounded-xl border border-line bg-white p-3 text-xs shadow-popover">
                  <div className="flex items-center gap-2">
                    <span className="select-none text-ink-muted">/</span>
                    <a
                      href="https://smart.nihplod.cn/admin"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-brand-charcoal/70 transition-colors hover:text-brand-primary"
                      onClick={() => setBreadcrumbOpen(false)}
                    >
                      后台登录（AI 护肤顾问）
                      <ExternalLink className="h-3 w-3 text-ink-muted" />
                    </a>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="select-none text-ink-muted">/</span>
                    <a
                      href="https://ba.nihplod.cn/admin"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-brand-charcoal/70 transition-colors hover:text-brand-primary"
                      onClick={() => setBreadcrumbOpen(false)}
                    >
                      后台登录（授权管理）
                      <ExternalLink className="h-3 w-3 text-ink-muted" />
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* 页脚 */}
      <footer className="flex flex-col items-center gap-1 px-6 pb-6">
        <p className="text-xs font-light tracking-widest text-ink-muted">
          &copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.
        </p>
        <div className="flex items-center justify-center gap-2 whitespace-nowrap text-xs font-light tracking-normal text-ink-muted">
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
