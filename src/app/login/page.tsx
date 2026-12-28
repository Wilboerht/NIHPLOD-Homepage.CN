"use client";

/**
 * NIHPLOD 统一登录页
 * /login
 *
 * 作为官网唯一的登录/注册/找回密码/授权确认/微信绑定入口。
 * 视觉与动效完全对齐旧版 AuthModal 弹窗：
 * - PC：右侧固定白色面板，从右侧滑入。
 * - 移动端：全屏米色面板，从右侧滑入。
 */
import { useState, useEffect, useRef, Suspense, useCallback } from "react";
import Image from "next/image";
import { useMounted } from "@/hooks/useMounted";
import { useRouter, useSearchParams } from "next/navigation";

import { m, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  Clock,
  LogIn,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { useAuth } from "@/contexts/AuthContext";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { solveCaptcha } from "@/lib/captcha-client";
import { SESSION_EXPIRED_HINT_KEY } from "@/lib/fetch-with-auth";
import { isSafeSameOriginUrlOrPath } from "@/lib/url-safety";
import { maskPhone } from "@/lib/mask-phone";
import { validatePasswordStrength, getErrorMessage } from "@/components/website/auth/auth-utils";
import { AuthHeader } from "@/components/website/auth/AuthHeader";
import { LoginForm } from "@/components/website/auth/LoginForm";
import { RegisterForm } from "@/components/website/auth/RegisterForm";
import { ForgotPasswordForm } from "@/components/website/auth/ForgotPasswordForm";
import { WechatBindForm } from "@/components/website/auth/WechatBindForm";
import { SecurityPanel } from "@/components/website/user-center/panels/SecurityPanel";
import type { AuthFieldErrors } from "@/components/website/auth/AuthFieldError";

type AuthMode = "login" | "register" | "reset" | "consent" | "wechat-bind";

const VALID_MODES: AuthMode[] = ["login", "register", "reset", "consent", "wechat-bind"];

/**
 * consent 提交失败时的用户友好文案映射（按 error code）。
 * error_description 仅作兜底，且过滤纯英文技术文案，避免暴露实现细节。
 */
const CONSENT_ERROR_MESSAGES: Record<string, string> = {
  invalid_request: "授权请求参数有误，请返回应用重新发起授权",
  unauthorized: "登录状态已过期，请刷新页面后重试",
  account_disabled: "账户不可用，请联系客服",
  rate_limited: "操作过于频繁，请稍后重试",
  server_error: "服务器繁忙，请稍后重试",
  csrf_forbidden: "安全校验失败，请刷新页面后重试",
};

/**
 * 短信服务不可用（生产环境 mock 短信时 send-code 返回 503 + SMS_UNAVAILABLE）的统一提示。
 * 命中该错误码时不得提示"验证码已发送"，也不进入重发倒计时。
 */
const SMS_UNAVAILABLE_MESSAGE = "短信服务暂不可用，请使用密码登录或联系客服（service@nihplod.cn）";

function isSmsUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.code === "SMS_UNAVAILABLE";
}

function friendlyConsentError(data: { error?: string; error_description?: string }): string {
  if (data.error && CONSENT_ERROR_MESSAGES[data.error]) {
    return CONSENT_ERROR_MESSAGES[data.error];
  }
  const desc = data.error_description || "";
  // 仅当描述包含中文时才直接展示（服务端面向用户的文案已中文化）
  if (desc && /[一-龥]/.test(desc)) return desc;
  return "操作失败，请稍后重试";
}

function buildLoginUrl(
  mode: AuthMode,
  returnTo: string | null,
  extra: Record<string, string> = {}
) {
  const params = new URLSearchParams();
  if (mode !== "login") params.set("mode", mode);
  if (returnTo) params.set("return_to", returnTo);
  Object.entries(extra).forEach(([k, v]) => params.set(k, v));
  const query = params.toString();
  return `/login${query ? `?${query}` : ""}`;
}

/** 成功过渡视图最短展示时长：打勾描边 + 文案停留，避免网络快时一闪而过 */
const MIN_AUTH_SUCCESS_MS = 800;

/** 授权提交超时：避免接口挂起时按钮一直停在「处理中…」 */
const CONSENT_SUBMIT_TIMEOUT_MS = 15_000;

function readCsrfTokenFromCookie(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)__Host-csrf_token=([^;]*)/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
}

/**
 * 会话过期内嵌提示
 * 随登录表单一起淡入（替代浮动 toast），说明被强制退出登录的原因。
 */
function SessionExpiredNotice() {
  // 一次性读取专属原因（如"设备数已达上限"），读取后清除避免下次误显示；
  // 仅展示 10 分钟内的 hint，防止历史残留提示在无关过期场景误报
  const [hint] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const raw = sessionStorage.getItem(SESSION_EXPIRED_HINT_KEY);
    if (raw) sessionStorage.removeItem(SESSION_EXPIRED_HINT_KEY);
    if (!raw) return null;
    const separator = raw.indexOf("|");
    if (separator <= 0) return null;
    const timestamp = Number(raw.slice(0, separator));
    if (!Number.isFinite(timestamp) || Date.now() - timestamp > 10 * 60 * 1000) return null;
    return raw.slice(separator + 1) || null;
  });
  return (
    <m.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      role="alert"
      className="mb-3.5 flex items-start gap-2.5 rounded-[14px] border border-amber-200/70 bg-[#FBF4E6] px-3.5 py-2.5"
    >
      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" strokeWidth={1.8} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[13px] font-medium leading-[1.5] text-brand-charcoal">登录已过期，请重新登录</p>
        <p className="mt-0.5 text-[12px] font-light leading-[1.65] text-brand-ink-soft">
          {hint || "为了保障账号安全，请重新验证身份后继续"}
        </p>
      </div>
    </m.div>
  );
}

function AuthCopyright({ className = "" }: { className?: string }) {
  return (
    <footer className={`shrink-0 px-6 text-center ${className}`}>
      <p className="text-[10px] font-normal tracking-[0.08em] text-brand-charcoal-light">
        &copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.
      </p>
    </footer>
  );
}

/**
 * 登录/注册/绑定成功过渡视图
 * 面板内容淡出后淡入：圆环 + 对勾描边动画 + 文案，替代成�?toast�?
 */
function AuthSuccessView({ message, hint }: { message: string; hint: string }) {
  const reduceMotion = useReducedMotion();

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-5 py-16"
    >
      <svg viewBox="0 0 48 48" className="h-16 w-16" fill="none" aria-hidden="true">
        <m.circle
          cx="24"
          cy="24"
          r="22"
          stroke="currentColor"
          strokeWidth="1.5"
          className="text-brand-charcoal/20"
          initial={reduceMotion ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
        />
        <m.path
          d="M15 24.5 21.5 31 33 18.5"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-brand-charcoal"
          initial={reduceMotion ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.26, delay: reduceMotion ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>
      <p className="text-lg font-light tracking-[0.2em] text-brand-charcoal">{message}</p>
      <m.p
        initial={reduceMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2, delay: reduceMotion ? 0 : 0.2 }}
        className="text-xs font-light tracking-[0.04em] text-brand-charcoal-light"
      >
        {hint}
      </m.p>
    </div>
  );
}

function LoginPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isMobile = useIsMobile();
  const prefersReducedMotion = useReducedMotion();
  const { user, isLoading: authLoading, refreshUser } = useAuth();

  const returnTo = searchParams.get("return_to");
  const rawMode = searchParams.get("mode");
  const mode: AuthMode = VALID_MODES.includes(rawMode as AuthMode)
    ? (rawMode as AuthMode)
    : "login";
  const clientNameParam = searchParams.get("client_name");
  const clientName = (clientNameParam || "第三方应用").replace(/[<>"'&`\/\\;]/g, "").slice(0, 50);
  const oauthId = searchParams.get("oauth_id") || "";
  const oauthParamsFromUrl = searchParams.get("oauth_params") || "";
  // SSO 登录上下文：authorize 重定向登录页时透传 reauth / login_hint
  const reauth = searchParams.get("reauth") === "1";
  const loginHint = (searchParams.get("login_hint") || "").replace(/\D/g, "").slice(0, 11);
  const isSsoLogin = !!returnTo?.startsWith("/api/oauth/authorize");
  // 会话过期被强制跳转而来（全局退出/令牌吊销）：提示原因
  const sessionExpired = searchParams.get("expired") === "1";

  const mounted = useMounted();
  const [oauthParams, setOauthParams] = useState(oauthParamsFromUrl);
  // 授权参数拉取失败原因：session=登录态已过期（401，可重新登录继续）；
  // network=网络/服务暂时不可用（可重试）；expired=参数过期（需回应用重新发起）
  const [oauthParamsError, setOauthParamsError] = useState<
    "session" | "network" | "expired" | null
  >(null);

  const retryOAuthParams = useCallback(() => {
    setOauthParamsError(null);
  }, []);

  // 新格式（oauth_id）：从服务端取回 OAuth 参数；旧格式（oauth_params）：直接使用 URL 值
  useEffect(() => {
    if (oauthParams || oauthParamsError || !oauthId) return;
    const controller = new AbortController();
    fetch(`/api/oauth/authorize?oauth_id=${encodeURIComponent(oauthId)}`, {
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (r) => {
        let d: { success?: boolean; data?: { params?: string } } = {};
        let parsed = false;
        try {
          d = await r.json();
          parsed = true;
        } catch {
          // 响应非 JSON（网关错误等）
        }
        if (controller.signal.aborted) return;
        if (d.success && d.data?.params) {
          setOauthParams(d.data.params as string);
          return;
        }
        if (r.status === 401) {
          setOauthParamsError("session");
        } else if (!parsed || r.status >= 500 || r.status === 429 || r.status === 408) {
          setOauthParamsError("network");
        } else {
          setOauthParamsError("expired");
        }
      })
      .catch((error: unknown) => {
        if ((error as { name?: string } | null)?.name === "AbortError") return;
        setOauthParamsError("network");
      });
    return () => controller.abort();
  }, [oauthId, oauthParams, oauthParamsError]);
  const csrfRequestRef = useRef<Promise<void> | null>(null);
  const ensureCsrfCookie = useCallback(async (signal?: AbortSignal): Promise<string> => {
    const existing = readCsrfTokenFromCookie();
    if (existing) return existing;
    if (!csrfRequestRef.current) {
      csrfRequestRef.current = fetch("/api/auth/csrf", { credentials: "same-origin" })
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          csrfRequestRef.current = null;
        });
    }
    const pending = csrfRequestRef.current;
    if (signal) {
      await new Promise<void>((resolve, reject) => {
        const abortError = () => {
          const error = new Error("Aborted");
          error.name = "AbortError";
          return error;
        };
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        const onAbort = () => reject(abortError());
        signal.addEventListener("abort", onAbort, { once: true });
        pending.then(
          () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
          (error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          }
        );
      });
    } else {
      await pending;
    }
    return readCsrfTokenFromCookie();
  }, []);
  // 确保 CSRF Cookie 已设置（首次访问 consent 页时可能缺失；与提交共用同一请求避免并发覆盖）
  useEffect(() => {
    void ensureCsrfCookie();
  }, [ensureCsrfCookie]);

  // consent 模式：拉取当前登录用户（authorize GET 已验证登录态，此处走会话接口取展示信息）
  const [consentUser, setConsentUser] = useState<{
    nickname: string | null;
    phone: string;
  } | null>(null);
  useEffect(() => {
    if (mode !== "consent") return;
    fetch("/api/user/profile")
      .then((r) => r.json())
      .then((d) => {
        if (d.success && d.data?.user) {
          setConsentUser({
            nickname: d.data.user.nickname ?? null,
            phone: d.data.user.phone || "",
          });
        }
      })
      .catch(() => {});
  }, [mode]);

  // Login Fields
  // login_hint 预填手机号（仅当它是合法手机号格式时）
  const [loginPhone, setLoginPhone] = useState(() =>
    /^1[3-9]\d{9}$/.test(loginHint) ? loginHint : ""
  );
  const [loginPassword, setLoginPassword] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [loginMethod, setLoginMethod] = useState<"password" | "code">("password");
  const [passwordChangeRequired, setPasswordChangeRequired] = useState(false);
  const [loginCodeCountdown, setLoginCodeCountdown] = useState(0);
  const [loginCodeSending, setLoginCodeSending] = useState(false);

  const [loading, setLoading] = useState(false);

  // Register Fields
  const [regName, setRegName] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regCode, setRegCode] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regConfirmPassword, setRegConfirmPassword] = useState("");
  const [regCodeSending, setRegCodeSending] = useState(false);
  const [regCountdown, setRegCountdown] = useState(0);

  // Forgot Password Fields
  const [forgotPhone, setForgotPhone] = useState("");
  const [forgotSubmitted, setForgotSubmitted] = useState(false);
  const [resetCode, setResetCode] = useState("");
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");
  const [resetCountdown, setResetCountdown] = useState(0);

  const [showPassword, setShowPassword] = useState(false);
  const [mobileAgreed, setMobileAgreed] = useState(false);
  const [agreementShake, setAgreementShake] = useState(0);
  /** 登录/注册/绑定成功过渡文案（null 表示未进入成功态） */
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [mobileForgotStep, setMobileForgotStep] = useState<
    "phone" | "code" | "password" | "success"
  >("phone");

  const [consentAction, setConsentAction] = useState<"approve" | "deny" | null>(null);
  const [consentError, setConsentError] = useState("");
  const [expandedScopeGroup, setExpandedScopeGroup] = useState<string | null>(null);
  const consentSubmittingRef = useRef(false);
  const consentLoading = consentAction !== null;

  // 内联错误提示（替代浮动 toast，同一时刻只有一个模式可见，故各模式共用）
  /** 字段级错误：展示在对应输入框下方 */
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  /** 表单级错误（服务端返回）：展示在提交按钮上方 */
  const [formError, setFormError] = useState("");
  /** 重置密码成功后回到登录页的顶部成功提示 */
  const [loginNotice, setLoginNotice] = useState("");
  /** 跨模式携带的提示/预填：模式切换时的渲染期重置会清空表单状态，需在切换完成后再写入 */
  const pendingModePayload = useRef<{
    loginPhone?: string;
    loginNotice?: string;
    resetError?: string;
    forgotPhone?: string;
  } | null>(null);
  const authRequestIdRef = useRef(0);
  const loginSubmitRef = useRef(false);
  const registerSubmitRef = useRef(false);
  const wechatBindSubmitRef = useRef(false);
  const loginAbortRef = useRef<AbortController | null>(null);
  const registerAbortRef = useRef<AbortController | null>(null);
  const loginCodeSendingRef = useRef(false);
  const regCodeSendingRef = useRef(false);
  const bindCodeSendingRef = useRef(false);
  const loginCodeRequestRef = useRef(0);
  const regCodeRequestRef = useRef(0);
  const bindCodeRequestRef = useRef(0);
  const loginCodeDeadlineRef = useRef(0);
  const regDeadlineRef = useRef(0);
  const resetDeadlineRef = useRef(0);

  const isSafeReturnTo = useCallback((url: string): boolean => {
    // 统一走 src/lib/url-safety：拒绝反斜杠/控制字符（"/\evil.com" 会被浏览器解析为跨站）
    // 与危险 scheme，仅放行站内相对路径或同源 http(s) 绝对地址
    return isSafeSameOriginUrlOrPath(url, window.location.origin);
  }, []);

  const navigateToReturnTo = useCallback(
    (rawReturnTo?: string | null) => {
      if (!rawReturnTo) {
        router.push("/");
        return;
      }
      // useSearchParams 已经解码一次，不能再次 decodeURIComponent，
      // 否则合法的 %25 等编码会被破坏甚至抛 URI malformed。
      const decoded = rawReturnTo;
      if (!isSafeReturnTo(decoded)) {
        router.push("/");
        return;
      }
      // 授权端点必须使用完整页面导航，确保 Cookie / middleware 状态正确切换
      if (decoded.startsWith("/api/oauth/authorize")) {
        window.location.assign(decoded);
        return;
      }
      router.push(decoded);
    },
    [router, isSafeReturnTo]
  );

  // 已登录用户直接访问 /login：重定向到 return_to（经安全校验）或首页。
  // 豁免 SSO 授权场景（return_to 指向 /api/oauth/authorize，或 URL 携带 oauth_id /
  // oauth_params / client_id / reauth）：这些场景往往是授权方要求重新认证或切换账号，
  // 重定向会打断 SSO reauth 流程。consent / wechat-bind 模式同样依赖登录态，一并豁免。
  useEffect(() => {
    if (authLoading || !user) return;
    // 成功过渡态由 handleAuthSuccess 统一控制跳转时序，避免刷新登录态后提前跳走打断动画
    if (authSuccess) return;
    if (mode === "consent" || mode === "wechat-bind") return;
    const isSsoContext =
      isSsoLogin || !!oauthId || !!oauthParamsFromUrl || reauth || !!searchParams.get("client_id");
    if (isSsoContext) return;
    navigateToReturnTo(returnTo);
  }, [
    authLoading,
    user,
    authSuccess,
    mode,
    isSsoLogin,
    oauthId,
    oauthParamsFromUrl,
    reauth,
    searchParams,
    returnTo,
    navigateToReturnTo,
  ]);

  const getConsentReturnTarget = useCallback((): string | null => {
    if (searchParams.get("from_consent") !== "1") return null;
    const raw = searchParams.get("consent_return_to");
    if (!raw || !isSafeReturnTo(raw)) return null;
    try {
      const target = new URL(raw, window.location.origin);
      if (
        target.origin !== window.location.origin ||
        target.pathname !== "/login" ||
        target.searchParams.get("mode") !== "consent"
      ) {
        return null;
      }
      return `${target.pathname}${target.search}`;
    } catch {
      return null;
    }
  }, [searchParams, isSafeReturnTo]);

  const handleClose = useCallback(() => {
    loginAbortRef.current?.abort();
    registerAbortRef.current?.abort();
    // 从授权页"切换账号"进入登录：返回应回到原授权页，而不是直接取消授权
    if (mode === "login") {
      const consentReturn = getConsentReturnTarget();
      if (consentReturn) {
        router.push(consentReturn);
        return;
      }
    }
    // 返回时目标页抽屉保持收起
    try {
      sessionStorage.setItem("nihplod_drawer_return_collapsed", "1");
    } catch {
      /* sessionStorage 不可用时忽略 */
    }
    // SSO 授权场景：返回 = 取消授权。从 return_to 解析原 authorize 参数，
    // 经 /api/oauth/cancel 服务端校验 redirect_uri 归属后 302 回子项目 callback
    // （error=access_denied）。避免直接跳回 authorize 死循环或错误回到主站首页。
    if (returnTo?.startsWith("/api/oauth/authorize")) {
      try {
        const authorizeUrl = new URL(returnTo, window.location.origin);
        const clientId = authorizeUrl.searchParams.get("client_id");
        const redirectUri = authorizeUrl.searchParams.get("redirect_uri");
        const state = authorizeUrl.searchParams.get("state");
        if (clientId && redirectUri && state) {
          const cancelParams = new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirectUri,
            state,
          });
          const popupNonce = authorizeUrl.searchParams.get("popup_nonce");
          if (popupNonce) cancelParams.set("popup_nonce", popupNonce);
          // 必须完整页面导航：cancel 端点 302 重定向到跨域子项目回调
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/api/oauth/cancel?${cancelParams.toString()}`);
          return;
        }
      } catch {
        // 解析失败：回退到原有返回逻辑
      }
    }
    navigateToReturnTo(returnTo);
  }, [navigateToReturnTo, returnTo, mode, getConsentReturnTarget, router]);

  const switchMode = useCallback(
    (nextMode: AuthMode) => {
      loginAbortRef.current?.abort();
      registerAbortRef.current?.abort();
      // 模式切换只保留 oauth_id（新格式），不再把完整 oauth_params 写回 URL
      const extra: Record<string, string> = {};
      if (mode === "consent" && oauthId) {
        extra.oauth_id = oauthId;
      }
      // 保留"从授权页切换账号"标记，确保登录/注册/找回之间切换后返回仍回授权页
      const fromConsent = searchParams.get("from_consent");
      const consentReturnTo = searchParams.get("consent_return_to");
      if (fromConsent === "1" && consentReturnTo) {
        extra.from_consent = "1";
        extra.consent_return_to = consentReturnTo;
      }
      router.replace(buildLoginUrl(nextMode, returnTo, extra));
    },
    [mode, oauthId, returnTo, router, searchParams]
  );

  // 模式切换时重置表单状态与字段数据（渲染阶段同步，避免 effect 内 setState）
  const [prevMode, setPrevMode] = useState(mode);
  if (prevMode !== mode) {
    setPrevMode(mode);
    authRequestIdRef.current += 1;
    loginSubmitRef.current = false;
    registerSubmitRef.current = false;
    wechatBindSubmitRef.current = false;
    loginCodeSendingRef.current = false;
    regCodeSendingRef.current = false;
    bindCodeSendingRef.current = false;
    loginCodeRequestRef.current += 1;
    regCodeRequestRef.current += 1;
    bindCodeRequestRef.current += 1;
    loginCodeDeadlineRef.current = 0;
    regDeadlineRef.current = 0;
    resetDeadlineRef.current = 0;
    setLoading(false);
    setForgotSubmitted(false);
    setRegCodeSending(false);
    setRegCountdown(0);
    setResetCountdown(0);
    setMobileAgreed(false);
    setMobileForgotStep("phone");
    setLoginMethod("password");
    setLoginCode("");
    setLoginCodeCountdown(0);
    setLoginCodeSending(false);
    setConsentError("");
    setExpandedScopeGroup(null);
    setShowPassword(false);
    setLoginPhone("");
    setLoginPassword("");
    setRegName("");
    setRegPhone("");
    setRegCode("");
    setRegPassword("");
    setRegConfirmPassword("");
    setForgotPhone("");
    setResetCode("");
    setResetNewPassword("");
    setResetConfirmPassword("");
    setFieldErrors({});
    setFormError("");
    setLoginNotice("");
    setPasswordChangeRequired(false);
  }

  // 跨模式提示/预填的落地：渲染期重置完成后（effect 晚于渲染期 setState 生效）再写入，
  // 用于"密码过期跳重置页带错误说明"、"重置成功回登录页带成功提示+预填手机号"
  useEffect(() => {
    const pending = pendingModePayload.current;
    if (!pending) return;
    if (mode === "login") {
      pendingModePayload.current = null;
      if (pending.loginPhone !== undefined) setLoginPhone(pending.loginPhone);
      if (pending.loginNotice) setLoginNotice(pending.loginNotice);
    } else if (mode === "reset") {
      pendingModePayload.current = null;
      if (pending.resetError) setFormError(pending.resetError);
      if (pending.forgotPhone !== undefined) setForgotPhone(pending.forgotPhone);
    }
  }, [mode]);

  /** 清除某个字段的内联错误 */
  const clearFieldError = (key: keyof AuthFieldErrors) => {
    setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  /** 字段输入回调：写入新值，同时清除该字段错误与表单级错误 */
  const fieldChange = (setter: (v: string) => void, key?: keyof AuthFieldErrors) => {
    return (v: string) => {
      setter(v);
      if (key) clearFieldError(key);
      setFormError((prev) => (prev ? "" : prev));
    };
  };

  /** 协议勾选变化：勾选/取消都清除协议错误 */
  const handleAgreedChange = (v: boolean) => {
    setMobileAgreed(v);
    clearFieldError("agreement");
  };

  const focusFirstAuthError = (form: "login" | "register", errors: AuthFieldErrors) => {
    const prefix = isMobile ? "mobile" : "pc";
    const order: (keyof AuthFieldErrors)[] = [
      "phone",
      "code",
      "password",
      "confirmPassword",
      "agreement",
    ];
    const ids: Record<string, string> =
      form === "login"
        ? {
            phone: `${prefix}-login-phone`,
            code: `${prefix}-login-code`,
            password: `${prefix}-login-password`,
            agreement: "login-agreement",
          }
        : {
            phone: `${prefix}-register-phone`,
            code: `${prefix}-register-code`,
            password: `${prefix}-register-password`,
            confirmPassword: `${prefix}-register-confirm`,
            agreement: "register-agreement",
          };
    for (const key of order) {
      if (!errors[key]) continue;
      const el = document.getElementById(ids[key]);
      if (el) {
        el.focus();
        el.scrollIntoView?.({ block: "center" });
        return;
      }
    }
  };

  const handleLoginPhoneChange = (value: string) => {
    if (value !== loginPhone) {
      setLoginCode("");
      setLoginCodeCountdown(0);
      loginCodeDeadlineRef.current = 0;
      loginCodeRequestRef.current += 1;
      loginCodeSendingRef.current = false;
      setLoginCodeSending(false);
      clearFieldError("code");
    }
    fieldChange(setLoginPhone, "phone")(value);
  };

  const handleRegPhoneChange = (value: string) => {
    if (value !== regPhone) {
      setRegCode("");
      setRegCountdown(0);
      regDeadlineRef.current = 0;
      setRegCodeSending(false);
      regCodeSendingRef.current = false;
      bindCodeSendingRef.current = false;
      regCodeRequestRef.current += 1;
      bindCodeRequestRef.current += 1;
      clearFieldError("code");
    }
    fieldChange(setRegPhone, "phone")(value);
  };

  const startRegCountdown = (seconds = 60) => {
    regDeadlineRef.current = Date.now() + seconds * 1000;
    setRegCountdown(seconds);
  };
  const startResetCountdown = (seconds = 60) => {
    resetDeadlineRef.current = Date.now() + seconds * 1000;
    setResetCountdown(seconds);
  };
  const startLoginCodeCountdown = (seconds = 60) => {
    loginCodeDeadlineRef.current = Date.now() + seconds * 1000;
    setLoginCodeCountdown(seconds);
  };

  // PoW 人机验证（无感求解）：提交时后台求解，求解期间被点击的按钮原位显示「核验中…」。
  // 按流程区分（login=密码登录提交 / login-code=登录发码 / reg=注册·绑定发码 / reset=找回发码），
  // 避免共享态导致同屏其它按钮也误显示「核验中…」
  const [captchaSolving, setCaptchaSolving] = useState<
    "login" | "login-code" | "reg" | "reset" | null
  >(null);

  /** 求解 PoW token（期间置对应流程的 captchaSolving，供按钮展示「核验中…」） */
  const runWithCaptcha = async (
    flow: "login" | "login-code" | "reg" | "reset"
  ): Promise<string> => {
    setCaptchaSolving(flow);
    try {
      return await solveCaptcha();
    } finally {
      setCaptchaSolving(null);
    }
  };

  // Countdown 定时器：以截止时间戳计算剩余秒数，避免切后台节流导致倒计时漂移
  const regCountdownActive = regCountdown > 0;
  const resetCountdownActive = resetCountdown > 0;
  const loginCodeCountdownActive = loginCodeCountdown > 0;

  useEffect(() => {
    if (!regCountdownActive) return;
    const tick = () => {
      const remaining =
        regDeadlineRef.current > 0
          ? Math.max(0, Math.ceil((regDeadlineRef.current - Date.now()) / 1000))
          : 0;
      setRegCountdown(remaining);
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [regCountdownActive]);

  useEffect(() => {
    if (!resetCountdownActive) return;
    const tick = () => {
      const remaining =
        resetDeadlineRef.current > 0
          ? Math.max(0, Math.ceil((resetDeadlineRef.current - Date.now()) / 1000))
          : 0;
      setResetCountdown(remaining);
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [resetCountdownActive]);

  useEffect(() => {
    if (!loginCodeCountdownActive) return;
    const tick = () => {
      const remaining =
        loginCodeDeadlineRef.current > 0
          ? Math.max(0, Math.ceil((loginCodeDeadlineRef.current - Date.now()) / 1000))
          : 0;
      setLoginCodeCountdown(remaining);
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [loginCodeCountdownActive]);

  useEffect(() => {
    return () => {
      loginAbortRef.current?.abort();
      registerAbortRef.current?.abort();
    };
  }, []);

  // Lock body scroll on mobile (same as modal)
  useEffect(() => {
    document.body.style.overflow = "hidden";
    if (isMobile) {
      const scrollY = window.scrollY;
      document.body.style.position = "fixed";
      document.body.style.width = "100%";
      document.body.style.top = `-${scrollY}px`;
    }
    return () => {
      document.body.style.overflow = "unset";
      if (isMobile) {
        const scrollY = document.body.style.top;
        document.body.style.position = "";
        document.body.style.width = "";
        document.body.style.top = "";
        if (scrollY) {
          window.scrollTo(0, parseInt(scrollY) * -1);
        }
      }
    };
  }, [isMobile]);

  const handleAuthSuccess = async (successMessage: string, requestId?: number) => {
    if (requestId !== undefined && requestId !== authRequestIdRef.current) return;
    // 面板淡出并淡入成功视图（打勾动画），同时并行刷新登录态
    setAuthSuccess(successMessage);
    const startedAt = Date.now();
    try {
      await refreshUser(true);
    } catch {
      // refreshUser 失败时仍然继续导航——认证 Cookie 已由服务端设置
    }
    // 保证成功动画至少展示 MIN_AUTH_SUCCESS_MS，避免网络快时一闪而过
    const remaining = MIN_AUTH_SUCCESS_MS - (Date.now() - startedAt);
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
    // 登录成功返回站内原页：目标页抽屉保持收起（与 handleClose 行为一致）。
    // SSO 场景（return_to 指向 authorize）随即离站，不设此标记以免残留影响后续访问。
    if (!returnTo?.startsWith("/api/oauth/authorize")) {
      try {
        sessionStorage.setItem("nihplod_drawer_return_collapsed", "1");
      } catch {
        /* sessionStorage 不可用时忽略 */
      }
    }
    if (requestId !== undefined && requestId !== authRequestIdRef.current) return;
    navigateToReturnTo(returnTo);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginSubmitRef.current) return;
    setFieldErrors({});
    setFormError("");
    setLoginNotice("");
    const validationErrors: AuthFieldErrors = {};
    if (!/^1[3-9]\d{9}$/.test(loginPhone)) {
      validationErrors.phone = "请输入正确的 11 位手机号";
    }
    if (loginMethod === "code") {
      if (!/^\d{6}$/.test(loginCode)) {
        validationErrors.code = "请输入 6 位短信验证码";
      }
    } else if (!loginPassword) {
      validationErrors.password = "请输入密码";
    }
    if (!mobileAgreed) {
      validationErrors.agreement = "请先阅读并同意《服务条款》和《隐私政策》";
      setAgreementShake((n) => n + 1);
    }
    if (Object.values(validationErrors).some(Boolean)) {
      setFieldErrors(validationErrors);
      focusFirstAuthError("login", validationErrors);
      return;
    }
    loginSubmitRef.current = true;
    const requestId = ++authRequestIdRef.current;
    const controller = new AbortController();
    loginAbortRef.current?.abort();
    loginAbortRef.current = controller;
    try {
      let result: {
        user: { passwordChangeRequired?: boolean; consentRequired?: boolean };
      };
      if (loginMethod === "code") {
        // 验证码登录：短信码即凭证，无需人机验证
        setLoading(true);
        result = await apiPost(
          "/api/auth/login",
          {
            phone: loginPhone,
            code: loginCode,
            privacyConsent: mobileAgreed,
            termsConsent: mobileAgreed,
            marketingConsent: false,
          },
          { signal: controller.signal }
        );
      } else {
        // 密码登录先过 PoW 人机验证，提交期间按钮显示“登录中”
        const captchaToken = await runWithCaptcha("login");
        if (requestId !== authRequestIdRef.current || controller.signal.aborted) return;
        setLoading(true);
        result = await apiPost(
          "/api/auth/login-password",
          {
            phone: loginPhone,
            password: loginPassword,
            captchaToken,
            privacyConsent: mobileAgreed,
            termsConsent: mobileAgreed,
            marketingConsent: false,
          },
          { signal: controller.signal }
        );
      }
      if (requestId !== authRequestIdRef.current) return;
      if (result.user?.passwordChangeRequired) {
        if (loginMethod === "code") {
          pendingModePayload.current = {
            forgotPhone: loginPhone,
            resetError: "为完成账户安全验证，请通过手机验证码设置新密码",
          };
          switchMode("reset");
        } else {
          await refreshUser(true).catch(() => undefined);
          setPasswordChangeRequired(true);
        }
        return;
      }
      if (result.user?.consentRequired) {
        await refreshUser(true).catch(() => undefined);
        const next = returnTo ?? "/";
        router.push(`/consent?return_to=${encodeURIComponent(next)}`);
        return;
      }
      await handleAuthSuccess("登录成功", requestId);
    } catch (error) {
      if (requestId !== authRequestIdRef.current) return;
      if (error instanceof ApiError && error.code === "REQUEST_ABORTED") return;
      // 密码过期（密码登录/短信登录均可能）：引导进入"忘记密码"短信重置闭环。
      // 同时提示短信不可用时的兜底渠道（生产 mock 短信场景下短信重置走不通）。
      if (error instanceof ApiError && error.code === "PASSWORD_EXPIRED") {
        pendingModePayload.current = {
          resetError:
            "密码已过期，请通过短信验证码重置密码；如无法接收短信验证码，请联系客服 service@nihplod.cn 人工处理",
        };
        handleForgotPassword();
      } else {
        setFormError(getErrorMessage(error, "登录失败，请检查账号密码"));
      }
    } finally {
      if (loginAbortRef.current === controller) {
        loginAbortRef.current = null;
        loginSubmitRef.current = false;
      }
      if (requestId === authRequestIdRef.current) setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (registerSubmitRef.current) return;
    setFieldErrors({});
    setFormError("");
    const validationErrors: AuthFieldErrors = {};
    if (!/^1[3-9]\d{9}$/.test(regPhone)) {
      validationErrors.phone = "请输入正确的 11 位手机号";
    }
    if (!/^\d{6}$/.test(regCode)) {
      validationErrors.code = "请输入 6 位短信验证码";
    }
    const passwordCheck = validatePasswordStrength(regPassword);
    if (!passwordCheck.valid) {
      validationErrors.password = passwordCheck.message || "密码不符合要求";
    }
    if (regPassword !== regConfirmPassword) {
      validationErrors.confirmPassword = "两次密码输入不一致，请重新输入";
    }
    if (!mobileAgreed) {
      validationErrors.agreement = "请先阅读并同意《服务条款》和《隐私政策》";
      setAgreementShake((n) => n + 1);
    }
    if (Object.values(validationErrors).some(Boolean)) {
      setFieldErrors(validationErrors);
      if (isMobile && (validationErrors.phone || validationErrors.code)) {
        setFormError(validationErrors.phone || validationErrors.code || "");
        return;
      }
      focusFirstAuthError("register", validationErrors);
      return;
    }
    registerSubmitRef.current = true;
    setLoading(true);
    const requestId = ++authRequestIdRef.current;
    const controller = new AbortController();
    registerAbortRef.current?.abort();
    registerAbortRef.current = controller;
    try {
      await apiPost(
        "/api/auth/register",
        {
          name: regName,
          phone: regPhone,
          code: regCode,
          password: regPassword,
          confirmPassword: regConfirmPassword,
          privacyConsent: mobileAgreed,
          termsConsent: mobileAgreed,
          marketingConsent: false,
        },
        { signal: controller.signal }
      );
      if (requestId !== authRequestIdRef.current) return;
      await handleAuthSuccess("注册成功", requestId);
    } catch (error) {
      if (requestId !== authRequestIdRef.current) return;
      if (error instanceof ApiError && error.code === "REQUEST_ABORTED") return;
      setFormError(getErrorMessage(error, "注册失败，请稍后重试"));
    } finally {
      if (registerAbortRef.current === controller) {
        registerAbortRef.current = null;
        registerSubmitRef.current = false;
      }
      if (requestId === authRequestIdRef.current) setLoading(false);
    }
  };

  const handleWechatBind = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wechatBindSubmitRef.current) return;
    setFieldErrors({});
    setFormError("");
    const validationErrors: AuthFieldErrors = {};
    if (!/^1[3-9]\d{9}$/.test(regPhone)) {
      validationErrors.phone = "请输入正确的 11 位手机号";
    }
    if (!/^\d{6}$/.test(regCode)) {
      validationErrors.code = "请输入 6 位短信验证码";
    }
    // 密码可选：留空由服务端自动生成（用户之后可通过短信验证码登录/重置密码）
    if (regPassword.length > 0) {
      const passwordCheck = validatePasswordStrength(regPassword);
      if (!passwordCheck.valid) {
        validationErrors.password = passwordCheck.message || "密码不符合要求";
      }
    }
    if (!mobileAgreed) {
      validationErrors.agreement = "请先阅读并同意《服务条款》和《隐私政策》";
      setAgreementShake((n) => n + 1);
    }
    if (Object.values(validationErrors).some(Boolean)) {
      setFieldErrors(validationErrors);
      return;
    }
    wechatBindSubmitRef.current = true;
    setLoading(true);
    const requestId = ++authRequestIdRef.current;
    try {
      const bindResult = await apiPost<{ passwordGenerated?: boolean }>("/api/auth/wechat/bind", {
        phone: regPhone,
        code: regCode,
        ...(regPassword ? { password: regPassword } : {}),
        allowAutoPassword: !regPassword,
        privacyConsent: mobileAgreed,
        termsConsent: mobileAgreed,
        marketingConsent: false,
      });
      if (requestId !== authRequestIdRef.current) return;
      const consent = await apiGet<{ required?: boolean }>("/api/user/consent").catch(() => null);
      if (requestId !== authRequestIdRef.current) return;
      if (consent?.required) {
        await refreshUser(true).catch(() => undefined);
        router.push(`/consent?return_to=${encodeURIComponent(returnTo ?? "/")}`);
        return;
      }
      await handleAuthSuccess(
        bindResult?.passwordGenerated ? "绑定成功，已自动生成登录密码" : "绑定成功"
      );
    } catch (error) {
      if (requestId !== authRequestIdRef.current) return;
      setFormError(getErrorMessage(error, "绑定失败，请稍后重试"));
    } finally {
      wechatBindSubmitRef.current = false;
      if (requestId === authRequestIdRef.current) setLoading(false);
    }
  };

  const handleSendRegCode = async () => {
    if (regCodeSendingRef.current) return;
    if (!/^1[3-9]\d{9}$/.test(regPhone)) {
      setFieldErrors((prev) => ({ ...prev, phone: "请输入正确的手机号" }));
      document.getElementById(isMobile ? "mobile-register-phone" : "pc-register-phone")?.focus();
      return;
    }
    setFormError("");
    const requestToken = ++regCodeRequestRef.current;
    const authSnapshot = authRequestIdRef.current;
    regCodeSendingRef.current = true;
    try {
      const captchaToken = await runWithCaptcha("reg");
      if (requestToken !== regCodeRequestRef.current || authSnapshot !== authRequestIdRef.current) {
        return;
      }
      setRegCodeSending(true);
      await apiPost("/api/auth/send-code", { phone: regPhone, type: "register", captchaToken });
      if (requestToken !== regCodeRequestRef.current || authSnapshot !== authRequestIdRef.current) {
        return;
      }
      // 服务商真实受理后开始倒计时并提示已发送
      startRegCountdown(60);
    } catch (error) {
      if (requestToken !== regCodeRequestRef.current || authSnapshot !== authRequestIdRef.current) {
        return;
      }
      if (error instanceof ApiError && error.code === "REQUEST_ABORTED") return;
      // SMS_UNAVAILABLE：生产环境 mock 短信，未真实发送，不能提示"已发送"也不进倒计时
      setFieldErrors((prev) => ({
        ...prev,
        code: isSmsUnavailable(error)
          ? SMS_UNAVAILABLE_MESSAGE
          : getErrorMessage(error, "发送失败，请稍后重试"),
      }));
    } finally {
      if (requestToken === regCodeRequestRef.current) {
        regCodeSendingRef.current = false;
        setRegCodeSending(false);
      }
    }
  };

  /**
   * 微信绑定页专用发码：有效 bindToken/登录态下真实发送；
   * 授权失效时直接提示重新授权，不进入重发倒计时。
   */
  const handleSendBindCode = async () => {
    if (bindCodeSendingRef.current) return;
    if (!/^1[3-9]\d{9}$/.test(regPhone)) {
      setFieldErrors((prev) => ({ ...prev, phone: "请输入正确的手机号" }));
      document.getElementById(isMobile ? "mobile-register-phone" : "pc-register-phone")?.focus();
      return;
    }
    setFormError("");
    const requestToken = ++bindCodeRequestRef.current;
    const authSnapshot = authRequestIdRef.current;
    bindCodeSendingRef.current = true;
    try {
      const captchaToken = await runWithCaptcha("reg");
      if (
        requestToken !== bindCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      setRegCodeSending(true);
      await apiPost("/api/auth/send-code", { phone: regPhone, type: "bind", captchaToken });
      if (
        requestToken !== bindCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      startRegCountdown(60);
    } catch (error) {
      if (
        requestToken !== bindCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      if (error instanceof ApiError && error.code === "REQUEST_ABORTED") return;
      setFieldErrors((prev) => ({
        ...prev,
        code: isSmsUnavailable(error)
          ? SMS_UNAVAILABLE_MESSAGE
          : getErrorMessage(error, "发送失败，请稍后重试"),
      }));
    } finally {
      if (requestToken === bindCodeRequestRef.current) {
        bindCodeSendingRef.current = false;
        setRegCodeSending(false);
      }
    }
  };

  const handleSendResetLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    try {
      const captchaToken = await runWithCaptcha("reset");
      setLoading(true);
      await apiPost("/api/auth/send-code", { phone: forgotPhone, type: "reset", captchaToken });
      // 服务商真实受理后进入验证码输入步骤
      setForgotSubmitted(true);
      startResetCountdown(60);
    } catch (error) {
      setFormError(
        isSmsUnavailable(error)
          ? SMS_UNAVAILABLE_MESSAGE
          : getErrorMessage(error, "发送失败，请稍后重试")
      );
    } finally {
      setLoading(false);
    }
  };

  const handleMobileSendResetCode = async () => {
    if (!/^1[3-9]\d{9}$/.test(forgotPhone)) {
      setFieldErrors((prev) => ({ ...prev, phone: "请输入正确的手机号" }));
      return;
    }
    setFormError("");
    try {
      const captchaToken = await runWithCaptcha("reset");
      setLoading(true);
      await apiPost("/api/auth/send-code", { phone: forgotPhone, type: "reset", captchaToken });
      startResetCountdown(60);
      setMobileForgotStep("code");
    } catch (error) {
      setFormError(
        isSmsUnavailable(error)
          ? SMS_UNAVAILABLE_MESSAGE
          : getErrorMessage(error, "发送失败，请稍后重试")
      );
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError("");
    if (resetNewPassword !== resetConfirmPassword) {
      setFieldErrors({ confirmPassword: "两次密码输入不一致，请重新输入" });
      return;
    }
    const passwordCheck = validatePasswordStrength(resetNewPassword);
    if (!passwordCheck.valid) {
      setFieldErrors({ password: passwordCheck.message || "密码不符合要求" });
      return;
    }
    setLoading(true);
    try {
      await apiPost("/api/auth/reset-password", {
        phone: forgotPhone,
        code: resetCode,
        password: resetNewPassword,
        confirmPassword: resetConfirmPassword,
      });
      // 回到登录页后展示成功提示并预填手机号（经 pendingModePayload 避开模式切换重置）
      pendingModePayload.current = {
        loginPhone: forgotPhone,
        loginNotice: "密码已重置，请使用新密码登录",
      };
      switchMode("login");
      setResetCode("");
      setResetNewPassword("");
      setResetConfirmPassword("");
      setForgotSubmitted(false);
    } catch (error) {
      setFormError(getErrorMessage(error, "重置失败，请稍后重试"));
    } finally {
      setLoading(false);
    }
  };

  const handleMobileResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError("");
    if (resetNewPassword !== resetConfirmPassword) {
      setFieldErrors({ confirmPassword: "两次密码输入不一致，请重新输入" });
      return;
    }
    const passwordCheck = validatePasswordStrength(resetNewPassword);
    if (!passwordCheck.valid) {
      setFieldErrors({ password: passwordCheck.message || "密码不符合要求" });
      return;
    }
    setLoading(true);
    try {
      await apiPost("/api/auth/reset-password", {
        phone: forgotPhone,
        code: resetCode,
        password: resetNewPassword,
        confirmPassword: resetConfirmPassword,
      });
      setResetCode("");
      setResetNewPassword("");
      setResetConfirmPassword("");
      setMobileForgotStep("success");
    } catch (error) {
      setFormError(getErrorMessage(error, "重置失败，请稍后重试"));
    } finally {
      setLoading(false);
    }
  };

  const handleSendLoginCode = async () => {
    if (loginCodeSendingRef.current) return;
    if (!/^1[3-9]\d{9}$/.test(loginPhone)) {
      setFieldErrors((prev) => ({ ...prev, phone: "请输入正确的手机号" }));
      document.getElementById(isMobile ? "mobile-login-phone" : "pc-login-phone")?.focus();
      return;
    }
    setFormError("");
    const requestToken = ++loginCodeRequestRef.current;
    const authSnapshot = authRequestIdRef.current;
    loginCodeSendingRef.current = true;
    try {
      const captchaToken = await runWithCaptcha("login-code");
      if (
        requestToken !== loginCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      setLoginCodeSending(true);
      await apiPost("/api/auth/send-code", { phone: loginPhone, type: "login", captchaToken });
      if (
        requestToken !== loginCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      startLoginCodeCountdown(60);
    } catch (error) {
      if (
        requestToken !== loginCodeRequestRef.current ||
        authSnapshot !== authRequestIdRef.current
      ) {
        return;
      }
      if (error instanceof ApiError && error.code === "REQUEST_ABORTED") return;
      setFieldErrors((prev) => ({
        ...prev,
        code: isSmsUnavailable(error)
          ? SMS_UNAVAILABLE_MESSAGE
          : getErrorMessage(error, "发送失败，请稍后重试"),
      }));
    } finally {
      if (requestToken === loginCodeRequestRef.current) {
        loginCodeSendingRef.current = false;
        setLoginCodeSending(false);
      }
    }
  };

  const handleForgotPassword = () => {
    switchMode("reset");
    setForgotSubmitted(false);
    setResetCode("");
    setResetNewPassword("");
    setResetConfirmPassword("");
    setMobileForgotStep("phone");
  };

  const handleConsent = async (action: "approve" | "deny") => {
    if (consentSubmittingRef.current) return;
    consentSubmittingRef.current = true;
    setConsentAction(action);
    setConsentError("");
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), CONSENT_SUBMIT_TIMEOUT_MS);
    try {
      const params = new URLSearchParams(oauthParams);
      const csrfToken = await ensureCsrfCookie(controller.signal);
      const res = await fetch("/api/oauth/authorize", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          // 标识 AJAX 请求：服务端将以 200 JSON 返回 redirectUrl（fetch 读不到 302 的 Location）
          "X-Requested-With": "XMLHttpRequest",
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        },
        body: JSON.stringify({
          action,
          // 携带 oauth_id 使服务端可校验参数与 GET 阶段存储值一致，并补齐 popup_nonce
          ...(oauthId ? { oauth_id: oauthId } : {}),
          client_id: params.get("client_id"),
          redirect_uri: params.get("redirect_uri"),
          scope: params.get("scope"),
          state: params.get("state"),
          code_challenge: params.get("code_challenge"),
          code_challenge_method: params.get("code_challenge_method"),
          nonce: params.get("nonce"),
          popup_nonce: params.get("popup_nonce"),
        }),
        redirect: "manual",
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("Location");
        if (location) {
          window.location.href = location;
          return;
        }
      }

      if (res.status === 401) {
        setOauthParams("");
        setOauthParamsError("session");
        return;
      }

      let data: {
        success?: boolean;
        data?: { redirectUrl?: string };
        error?: string;
        error_description?: string;
      } = {};
      try {
        data = await res.json();
      } catch {
        setConsentError(
          res.status >= 500 ? CONSENT_ERROR_MESSAGES.server_error : "操作失败，请稍后重试"
        );
        return;
      }
      // AJAX 模式下服务端以 200 JSON 返回 redirectUrl（approve/deny 均是）
      if (data.success && data.data?.redirectUrl) {
        window.location.href = data.data.redirectUrl;
        return;
      }
      if (data.error === "unauthorized") {
        setOauthParams("");
        setOauthParamsError("session");
        return;
      }
      // oauth_id 过期/无效时切换到已过期态，提供取消授权/返回应用出口，避免死循环点按钮
      const description = String(data?.error_description || "");
      if (
        oauthId &&
        (data?.error === "invalid_request" || data?.error === "invalid_grant") &&
        /oauth_id|过期|无效/.test(description)
      ) {
        setOauthParams("");
        setOauthParamsError("expired");
        return;
      }
      setConsentError(friendlyConsentError(data));
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") {
        setConsentError("请求超时，请检查网络后重试");
      } else {
        setConsentError("网络异常，请检查网络后重试");
      }
    } finally {
      window.clearTimeout(timeoutId);
      consentSubmittingRef.current = false;
      setConsentAction(null);
    }
  };

  // consent 页"切换账号"：回到登录模式，登录成功后经 return_to 重新走 authorize（会生成新的 oauth_id）；
  // 同时携带原授权页地址，用户未登录直接返回时回到授权页而非取消授权。
  const handleSwitchAccount = () => {
    const authorizeReturnTo = oauthParams ? `/api/oauth/authorize?${oauthParams}` : returnTo;
    const consentReturnTo =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : "";
    router.push(
      buildLoginUrl("login", authorizeReturnTo, {
        client_name: clientName,
        ...(consentReturnTo
          ? { from_consent: "1", consent_return_to: consentReturnTo }
          : {}),
      })
    );
  };

  // consent 参数过期错误态"取消并返回应用"：oauth_id 已过期无法取回参数，
  // 利用 authorize 透传的 client_id/redirect_uri/state 走 cancel 端点（服务端重新校验归属）
  const handleCancelExpired = () => {
    const clientId = searchParams.get("client_id");
    const redirectUri = searchParams.get("redirect_uri");
    const stateParam = searchParams.get("state");
    if (clientId && redirectUri && stateParam) {
      const cancelParams = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        state: stateParam,
      });
      const popupNonce = searchParams.get("popup_nonce");
      if (popupNonce) cancelParams.set("popup_nonce", popupNonce);
      // 必须完整页面导航：cancel 端点 302 重定向到跨域子项目回调
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/api/oauth/cancel?${cancelParams.toString()}`);
      return;
    }
    router.push("/");
  };

  const handleSwitchToLogin = () => switchMode("login");
  const handleSwitchToRegister = () => switchMode("register");

  const isReturningToConsent =
    mode === "login" &&
    searchParams.get("from_consent") === "1" &&
    !!searchParams.get("consent_return_to");
  const authBusy =
    loading || captchaSolving !== null || loginCodeSending || regCodeSending;

  const renderAuthHeader = (variant: "pc" | "mobile") => {
    let title = "登录";
    let description: string | undefined;

    if (passwordChangeRequired) {
      title = "请修改临时密码";
      description = "临时密码仅用于本次身份验证，且有效期为 24 小时。设置新密码后再继续使用账户。";
    } else if (mode === "register") {
      title = "注册会员";
      description = clientNameParam
        ? `注册 NIHPLOD 账号，继续使用 ${clientName} 并保存你的肌肤档案`
        : "创建 NIHPLOD 账号，保存你的肌肤档案与测肤记录";
    } else if (mode === "reset") {
      title =
        (variant === "pc" && forgotSubmitted) ||
        (variant === "mobile" && mobileForgotStep !== "phone")
          ? "重置密码"
          : "找回密码";
    } else if (mode === "wechat-bind") {
      title = "绑定手机号";
      description = "微信授权成功，请绑定手机号以完成登录。";
    } else if (mode === "consent") {
      title = "授权登录";
      let clientHost = "";
      if (oauthParams) {
        try {
          const redirectUri = new URLSearchParams(oauthParams).get("redirect_uri");
          if (redirectUri) {
            const parsed = new URL(redirectUri);
            if (parsed.protocol === "https:" || parsed.protocol === "http:") {
              clientHost = parsed.host;
            }
          }
        } catch {
          clientHost = "";
        }
      }
      description = `授权 ${clientName} 访问您的 NIHPLOD 账号${clientHost ? ` · ${clientHost}` : ""}`;
    }

    return (
      <AuthHeader
        variant={variant}
        title={title}
        description={description}
        hideLogo={variant === "mobile"}
        context={
          mode === "login" && isSsoLogin && clientNameParam ? (
            <>
              <p>
                登录后继续使用{" "}
                <strong className="font-medium text-brand-charcoal">{clientName}</strong>
              </p>
              {reauth && (
                <p className="mt-1 text-xs leading-5 text-brand-charcoal-light">
                  应用要求重新验证身份，请重新登录
                </p>
              )}
            </>
          ) : undefined
        }
      />
    );
  };

  const renderForm = (variant: "pc" | "mobile") => {
    if (passwordChangeRequired) {
      return (
        <div className="space-y-5">
          <SecurityPanel
            onPasswordChanged={() => {
              setPasswordChangeRequired(false);
              void handleAuthSuccess("密码修改成功");
            }}
          />
        </div>
      );
    }
    switch (mode) {
      case "login":
        return (
          <LoginForm
            variant={variant}
            loginPhone={loginPhone}
            loginPassword={loginPassword}
            loginCode={loginCode}
            loginMethod={loginMethod}
            showPassword={showPassword}
            loginCodeCountdown={loginCodeCountdown}
            loginCodeSending={loginCodeSending}
            mobileAgreed={mobileAgreed}
            agreementShake={agreementShake}
            loading={loading}
            errors={fieldErrors}
            formError={formError}
            notice={loginNotice}
            submitVerifying={captchaSolving === "login"}
            codeVerifying={captchaSolving === "login-code"}
            onLoginPhoneChange={handleLoginPhoneChange}
            onLoginPasswordChange={fieldChange(setLoginPassword, "password")}
            onLoginCodeChange={fieldChange(setLoginCode, "code")}
            onShowPasswordToggle={() => setShowPassword(!showPassword)}
            onLoginMethodToggle={() => {
              setLoginMethod(loginMethod === "password" ? "code" : "password");
              setLoginCode("");
              setLoginPassword("");
              clearFieldError("code");
              clearFieldError("password");
              setFormError("");
            }}
            onMobileAgreedChange={handleAgreedChange}
            onSubmit={handleLogin}
            onSendLoginCode={handleSendLoginCode}
            onSwitchToRegister={handleSwitchToRegister}
            onForgotPassword={handleForgotPassword}
          />
        );
      case "register":
        return (
          <RegisterForm
            variant={variant}
            regName={regName}
            regPhone={regPhone}
            regCode={regCode}
            regPassword={regPassword}
            regConfirmPassword={regConfirmPassword}
            showPassword={showPassword}
            regCodeSending={regCodeSending}
            regCountdown={regCountdown}
            mobileAgreed={mobileAgreed}
            agreementShake={agreementShake}
            loading={loading}
            errors={fieldErrors}
            formError={formError}
            captchaSolving={captchaSolving === "reg"}
            onRegNameChange={fieldChange(setRegName)}
            onRegPhoneChange={handleRegPhoneChange}
            onRegCodeChange={fieldChange(setRegCode, "code")}
            onRegPasswordChange={fieldChange(setRegPassword, "password")}
            onRegConfirmPasswordChange={fieldChange(setRegConfirmPassword, "confirmPassword")}
            onShowPasswordToggle={() => setShowPassword(!showPassword)}
            onMobileAgreedChange={handleAgreedChange}
            onSubmit={handleRegister}
            onSendRegCode={handleSendRegCode}
            onSwitchToLogin={handleSwitchToLogin}
          />
        );
      case "reset":
        return (
          <ForgotPasswordForm
            variant={variant}
            forgotPhone={forgotPhone}
            forgotSubmitted={forgotSubmitted}
            resetCode={resetCode}
            resetNewPassword={resetNewPassword}
            resetConfirmPassword={resetConfirmPassword}
            showPassword={showPassword}
            resetCountdown={resetCountdown}
            mobileForgotStep={mobileForgotStep}
            loading={loading}
            errors={fieldErrors}
            formError={formError}
            captchaSolving={captchaSolving === "reset"}
            onForgotPhoneChange={fieldChange(setForgotPhone, "phone")}
            onResetCodeChange={fieldChange(setResetCode, "code")}
            onResetNewPasswordChange={fieldChange(setResetNewPassword, "password")}
            onResetConfirmPasswordChange={fieldChange(setResetConfirmPassword, "confirmPassword")}
            onShowPasswordToggle={() => setShowPassword(!showPassword)}
            onSendResetLink={handleSendResetLink}
            onMobileSendResetCode={handleMobileSendResetCode}
            onResetPassword={handleResetPassword}
            onMobileResetPassword={handleMobileResetPassword}
            onSwitchToLogin={handleSwitchToLogin}
            onMobileForgotStepChange={setMobileForgotStep}
            // 移动端重置成功"返回登录"：携带手机号预填与成功提示（经 pendingModePayload 避开模式切换重置）
            setLoginPhone={(v) => {
              pendingModePayload.current = {
                loginPhone: v,
                loginNotice: "密码已重置，请使用新密码登录",
              };
            }}
          />
        );
      case "wechat-bind":
        return (
          <WechatBindForm
            variant={variant}
            regPhone={regPhone}
            regCode={regCode}
            regPassword={regPassword}
            showPassword={showPassword}
            regCodeSending={regCodeSending}
            regCountdown={regCountdown}
            loading={loading}
            mobileAgreed={mobileAgreed}
            agreementShake={agreementShake}
            errors={fieldErrors}
            formError={formError}
            captchaSolving={captchaSolving === "reg"}
            onRegPhoneChange={handleRegPhoneChange}
            onRegCodeChange={fieldChange(setRegCode, "code")}
            onRegPasswordChange={fieldChange(setRegPassword, "password")}
            onShowPasswordToggle={() => setShowPassword(!showPassword)}
            onMobileAgreedChange={handleAgreedChange}
            onSubmit={handleWechatBind}
            onSendRegCode={handleSendBindCode}
          />
        );
      case "consent":
      default:
        return null;
    }
  };

  const scopeDescriptions: Record<string, string> = {
    openid: "识别您的账号（用于登录）",
    profile: "读取昵称、头像、性别及是否已设置密码",
    phone: "读取脱敏手机号",
    membership: "读取会员等级、累计消费；管理积分兑换与收货地址",
    birthday: "读取生日信息",
    "profile:write": "修改昵称、头像、生日、性别",
    "security:manage": "高敏感：查看安全记录，撤销其他应用授权、强制下线设备、解绑第三方身份",
    "phone:write": "高敏感：通过短信验证换绑手机号",
    "account:delete": "高敏感：通过短信验证申请或撤回账号注销",
    "password:write": "高敏感：通过原密码或短信验证修改、设置登录密码",
  };

  const scopeShortLabels: Record<string, string> = {
    openid: "识别您的账号（用于登录）",
    profile: "昵称头像",
    phone: "手机号",
    membership: "会员积分",
    birthday: "生日",
    "profile:write": "修改资料",
    "security:manage": "安全管理",
    "phone:write": "换绑手机号",
    "account:delete": "账号注销",
    "password:write": "修改密码",
  };

  const renderConsent = (variant: "pc" | "mobile") => {
    // 直接访问 /login?mode=consent（无 oauth_id / oauth_params）：参数缺失，显示错误态而非假 consent 页
    if (!oauthId && !oauthParams && !oauthParamsError) {
      return (
        <div className="flex flex-col items-center justify-center gap-4 rounded-[24px] border border-brand-border/55 bg-white/55 px-4 py-9 text-center">
          <p className="text-[13px] leading-[1.7] text-status-danger-fg">
            授权链接无效，请返回应用重新发起授权
          </p>
          <button
            type="button"
            onClick={() => router.push("/")}
            className="inline-flex h-11 min-w-[160px] cursor-pointer items-center justify-center rounded-full border border-brand-border/70 bg-white/60 px-5 text-[13px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm active:scale-[0.98]"
          >
            返回首页
          </button>
        </div>
      );
    }

    // oauth_id 参数仍在加载中或已失效
    if (!oauthParams) {
      if (oauthParamsError) {
        const isSessionExpired = oauthParamsError === "session";
        const isNetworkError = oauthParamsError === "network";
        const primaryAction = isSessionExpired || isNetworkError;
        return (
          <div
            role="alert"
            className="flex flex-col items-center justify-center gap-4 rounded-[24px] border border-brand-border/55 bg-white/55 px-4 py-9 text-center"
          >
            <p className="text-[13px] leading-[1.7] text-brand-ink-soft">
              {isSessionExpired
                ? "登录状态已过期，请重新登录后继续授权"
                : isNetworkError
                  ? "网络异常或服务暂时不可用，请检查网络后重试"
                  : "授权参数已过期或不存在，请返回应用重新发起授权"}
            </p>
            <div className="flex w-full max-w-[280px] flex-col gap-2.5">
              {isSessionExpired && (
                <button
                  type="button"
                  onClick={() => {
                    // 重新登录后回到本授权页（oauth_id 仍在有效期内时可直接继续授权）
                    const consentPath = window.location.pathname + window.location.search;
                    router.push(`/login?return_to=${encodeURIComponent(consentPath)}`);
                  }}
                  className="flex h-11 w-full cursor-pointer items-center justify-center rounded-full bg-brand-selected px-5 text-[13.5px] font-medium text-brand-charcoal transition-colors hover:bg-brand-selected/85 active:scale-[0.98]"
                >
                  重新登录
                </button>
              )}
              {isNetworkError && (
                <button
                  type="button"
                  onClick={retryOAuthParams}
                  className="flex h-11 w-full cursor-pointer items-center justify-center rounded-full bg-brand-selected px-5 text-[13.5px] font-medium text-brand-charcoal transition-colors hover:bg-brand-selected/85 active:scale-[0.98]"
                >
                  重新加载
                </button>
              )}
              <button
                type="button"
                onClick={handleCancelExpired}
                className={
                  primaryAction
                    ? "flex h-11 w-full cursor-pointer items-center justify-center rounded-full border border-brand-border/70 bg-white/60 px-5 text-[13px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm active:scale-[0.98]"
                    : "flex h-11 w-full cursor-pointer items-center justify-center rounded-full bg-brand-selected px-5 text-[13.5px] font-medium text-brand-charcoal transition-colors hover:bg-brand-selected/85 active:scale-[0.98]"
                }
              >
                取消并返回应用
              </button>
              <button
                type="button"
                onClick={() => router.push("/")}
                className="flex h-11 w-full cursor-pointer items-center justify-center rounded-full border border-brand-border/70 bg-white/60 px-5 text-[13px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm active:scale-[0.98]"
              >
                返回首页
              </button>
            </div>
          </div>
        );
      }
      return (
        <div
          role="status"
          className="flex flex-col items-center justify-center gap-3 py-14"
        >
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/15 border-t-brand-charcoal/55" />
          <p className="text-[13px] leading-5 text-brand-charcoal-light">正在加载授权信息...</p>
        </div>
      );
    }

    const params = new URLSearchParams(oauthParams);
    const requestedScopes = (params.get("scope") || "openid")
      .split(" ")
      .map((s) => s.trim())
      .filter(Boolean);
    const scopeGroups = [
      {
        title: "基础登录",
        icon: LogIn,
        scopes: requestedScopes.filter((scope) => scope === "openid"),
        sensitive: false,
      },
      {
        title: "账户资料与操作",
        icon: UserRound,
        scopes: requestedScopes.filter(
          (scope) =>
            scope !== "openid" &&
            scopeDescriptions[scope] &&
            !scopeDescriptions[scope].startsWith("高敏感：")
        ),
        sensitive: false,
      },
      {
        title: "高敏感权限",
        icon: AlertTriangle,
        scopes: requestedScopes.filter((scope) => scopeDescriptions[scope]?.startsWith("高敏感：")),
        sensitive: true,
      },
    ];

    const visibleScopeCount = scopeGroups.reduce((sum, group) => sum + group.scopes.length, 0);

    return (
      <div className={variant === "mobile" ? "flex flex-1 flex-col" : undefined}>
        <div className={variant === "mobile" ? "flex-1 space-y-3.5" : "space-y-4"}>
          {/* 当前登录用户身份 + 切换账号 */}
          {consentUser && (
            <div className="flex items-center gap-3 rounded-[20px] border border-brand-border/55 bg-white/55 px-4 py-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-surface-warm/75 text-brand-ink-soft">
                <UserRound className="h-4 w-4" strokeWidth={1.7} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[12px] leading-[1.5] text-brand-ink-soft">当前账号</p>
                <p className="mt-0.5 truncate text-[14px] font-medium leading-[1.5] text-brand-charcoal">
                  {consentUser.nickname || maskPhone(consentUser.phone)}
                  {consentUser.nickname && consentUser.phone && (
                    <span className="ml-1.5 text-[12px] font-normal text-brand-ink-soft">
                      {maskPhone(consentUser.phone)}
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={handleSwitchAccount}
                className="inline-flex h-11 shrink-0 items-center rounded-full px-3 text-[12.5px] text-brand-ink-soft transition-colors hover:bg-brand-surface-warm/70 hover:text-brand-charcoal active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25"
              >
                切换账号
              </button>
            </div>
          )}

          <div className="overflow-hidden rounded-[24px] border border-brand-border/55 bg-white/55">
            <div className="flex items-center justify-between gap-3 px-4 pb-3 pt-3.5">
              <p className="flex items-center gap-2 text-[14px] font-medium leading-[1.5] text-brand-charcoal">
                <ShieldCheck className="h-4 w-4 text-brand-bronze-dark/85" strokeWidth={1.6} />
                请求以下权限
              </p>
              <span className="shrink-0 text-[12px] font-normal text-brand-ink-soft">
                共 {visibleScopeCount} 项
              </span>
            </div>
            <div className="divide-y divide-brand-border/45 border-t border-brand-border/45 px-4">
              {scopeGroups.map((group, groupIndex) => {
                if (group.scopes.length === 0) return null;
                const groupId = `consent-scope-group-${groupIndex}`;
                const isOpen = expandedScopeGroup === group.title;
                const GroupIcon = group.icon;
                const groupSummary = group.scopes
                  .map(
                    (scope) =>
                      scopeShortLabels[scope] ??
                      scopeDescriptions[scope]?.replace(/^高敏感：/, "") ??
                      scope
                  )
                  .join(" · ");
                return (
                  <section key={group.title} aria-label={group.title}>
                    <button
                      type="button"
                      id={`consent-scope-trigger-${groupIndex}`}
                      aria-expanded={isOpen}
                      aria-controls={groupId}
                      onClick={() => {
                        const next = expandedScopeGroup === group.title ? null : group.title;
                        setExpandedScopeGroup(next);
                        if (next) {
                          window.requestAnimationFrame(() => {
                            document
                              .getElementById(`consent-scope-trigger-${groupIndex}`)
                              ?.scrollIntoView?.({
                                block: "nearest",
                                behavior: prefersReducedMotion ? "auto" : "smooth",
                              });
                          });
                        }
                      }}
                      className="-mx-4 flex min-h-11 w-[calc(100%+2rem)] scroll-mb-24 items-center justify-between gap-3 px-4 py-3 text-left transition-[background-color] duration-150 hover:bg-brand-surface-warm/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-charcoal/20 active:bg-brand-surface-warm/45"
                    >
                      <span className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center ${
                            group.sensitive ? "text-amber-600" : "text-brand-ink-soft/70"
                          }`}
                        >
                          <GroupIcon className="h-4 w-4" strokeWidth={1.7} aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={`truncate text-[14px] font-normal ${
                                group.sensitive ? "text-amber-800" : "text-brand-charcoal"
                              }`}
                            >
                              {group.title}
                            </span>
                            <span
                              className={`shrink-0 text-[12px] font-normal ${
                                group.sensitive ? "text-amber-800/80" : "text-brand-ink-soft/80"
                              }`}
                            >
                              {group.scopes.length} 项
                            </span>
                          </span>
                          {!isOpen && (
                            <span
                              className={`mt-1 block truncate text-[12.5px] font-light leading-[1.7] ${
                                group.sensitive ? "text-amber-800/90" : "text-brand-ink-soft"
                              }`}
                            >
                              {groupSummary}
                            </span>
                          )}
                        </span>
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className={`h-4 w-4 shrink-0 text-brand-charcoal-light transition-transform duration-200 ease-emphasized ${
                          isOpen ? "rotate-180" : ""
                        }`}
                        strokeWidth={1.6}
                      />
                    </button>
                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <m.div
                          key={groupId}
                          id={groupId}
                          initial={prefersReducedMotion ? false : { height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={
                            prefersReducedMotion
                              ? { duration: 0 }
                              : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
                          }
                          className="overflow-hidden"
                        >
                          <ul className="space-y-1.5 pb-3.5 pl-[30px] pr-2">
                            {group.scopes.map((scope) => (
                              <li
                                key={scope}
                                className={`flex items-start gap-2 text-[13px] leading-[1.75] ${
                                  group.sensitive ? "text-amber-900/85" : "text-brand-charcoal-light"
                                }`}
                              >
                                <span
                                  className={`mt-[7px] h-1 w-1 shrink-0 rounded-full ${
                                    group.sensitive ? "bg-amber-600/75" : "bg-brand-charcoal/30"
                                  }`}
                                />
                                <span>{scopeDescriptions[scope].replace(/^高敏感：/, "")}</span>
                              </li>
                            ))}
                          </ul>
                        </m.div>
                      )}
                    </AnimatePresence>
                  </section>
                );
              })}
            </div>
          </div>

          <p className="flex items-center justify-center gap-1.5 px-1 text-center text-[12px] leading-[1.7] text-brand-ink-soft/85">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            授权后可在用户中心「安全中心 → 授权管理」随时撤销
          </p>

          {consentError && (
            <div
              role="alert"
              className="rounded-[14px] border border-status-danger-line/70 bg-status-danger-soft/70 p-3 text-[13px] leading-[1.7] text-status-danger-fg"
            >
              {consentError}
            </div>
          )}
        </div>

          <div
            className={
              variant === "mobile"
                ? "sticky bottom-0 z-10 -mx-6 mt-4 flex shrink-0 gap-2.5 border-t border-brand-border/45 bg-[#FBF8F1]/95 px-6 pb-3 pt-3 backdrop-blur-sm"
                : "flex gap-3 pt-1"
            }
          >
            <button
              type="button"
              onClick={() => handleConsent("deny")}
              disabled={consentLoading}
              aria-busy={consentAction === "deny"}
              className={
                variant === "mobile"
                  ? "flex h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-brand-border/70 bg-white/60 text-[13px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
                  : "flex h-12 flex-1 items-center justify-center gap-2 rounded-none border border-[rgba(0,38,62,0.32)] bg-transparent text-[15px] font-light tracking-[0.15em] text-[#00263e]/70 transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[rgba(0,38,62,0.7)] hover:text-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100"
              }
            >
              {consentAction === "deny" ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#00263e]/20 border-t-[#00263e]" />
                  处理中…
                </>
              ) : (
                "取消授权"
              )}
            </button>
            <button
              type="button"
              onClick={() => handleConsent("approve")}
              disabled={consentLoading}
              aria-busy={consentAction === "approve"}
              className={
                variant === "mobile"
                  ? "flex h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-brand-selected text-[13.5px] font-medium tracking-[0.02em] text-brand-charcoal transition-colors hover:bg-brand-selected/85 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
                  : "flex h-12 flex-1 items-center justify-center gap-2 rounded-none border border-[rgba(0,38,62,0.75)] bg-transparent text-[15px] font-light tracking-[0.15em] text-[#00263e] transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100"
              }
            >
              {consentAction === "approve" ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#00263e]/20 border-t-[#00263e]" />
                  处理中…
                </>
              ) : (
                "同意并继续"
              )}
            </button>
          </div>
      </div>
    );
  };

  return (
    <AnimatePresence>
      {mounted && (
        <>
          {/* Backdrop (PC only) */}
          {!isMobile && (
            <m.div
              key="backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-0 z-[99998] bg-black/20 backdrop-blur-md"
            />
          )}

          {/* PC Panel */}
          {!isMobile && (
            <m.div
              key="pc-panel"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-y-0 right-0 z-[99999] hidden w-full flex-col bg-white lg:flex"
            >
              {/* Back button：login 模式返回 return_to（默认首页）；SSO 授权场景走取消授权（access_denied）；reset/register 返回登录；成功过渡期间隐藏避免误触中断 */}
              {!authSuccess && mode !== "wechat-bind" && mode !== "consent" && (
                <button
                  type="button"
                  onClick={mode === "login" ? handleClose : handleSwitchToLogin}
                  disabled={authBusy}
                  aria-label={
                    mode === "login"
                      ? isReturningToConsent
                        ? "返回授权页"
                        : returnTo?.startsWith("/api/oauth/authorize")
                          ? "取消登录"
                          : "返回首页"
                      : "返回登录"
                  }
                  className="absolute left-8 top-8 z-20 flex h-10 items-center gap-1.5 text-brand-charcoal/70 transition-colors hover:text-brand-charcoal/90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ArrowLeft size={20} strokeWidth={1.5} />
                  <span className="text-[14px] font-light tracking-[0.15em]">返回</span>
                </button>
              )}

              {/* Content area */}
              <div className="auth-scroll flex flex-1 flex-col overflow-y-auto overscroll-contain px-6">
                <main className="m-auto w-full max-w-[480px] py-8">
                  <AnimatePresence mode="wait">
                    <m.div
                      key={authSuccess ? "auth-success" : mode}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
                    >
                      {authSuccess ? (
                        <AuthSuccessView
                          message={authSuccess}
                          hint={isSsoLogin ? "正在返回应用…" : "正在跳转，请稍候…"}
                        />
                      ) : (
                        <>
                          {renderAuthHeader("pc")}
                          {sessionExpired && mode === "login" && <SessionExpiredNotice />}
                          {mode === "consent" ? renderConsent("pc") : renderForm("pc")}
                        </>
                      )}
                    </m.div>
                  </AnimatePresence>
                </main>
              </div>

              {/* PC footer：内容不足一屏时也固定在面板底部 */}
              <AuthCopyright className="pb-4 pt-1" />
            </m.div>
          )}

          {/* Mobile Panel */}
          {isMobile && (
            <m.div
              key="mobile-panel"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="fixed inset-0 z-[99999] flex flex-col bg-[#FBF8F1] pb-[env(safe-area-inset-bottom,0px)] lg:hidden"
            >
              {/* Mobile top bar：与测肤子站移动端顶部栏一致（64px + 居中 Logo h-7） */}
              <div className="relative shrink-0 bg-[#FBF8F1] pt-[env(safe-area-inset-top,0px)]">
                <div className="relative flex h-16 w-full items-center justify-center">
                  {!authSuccess && mode !== "consent" && (
                    <button
                      type="button"
                      disabled={authBusy}
                      aria-label={
                        mode === "reset"
                          ? "返回登录"
                          : isReturningToConsent
                            ? "返回授权页"
                            : returnTo?.startsWith("/api/oauth/authorize")
                              ? "取消登录"
                              : "返回"
                      }
                      onClick={
                        mode === "wechat-bind"
                          ? handleClose
                          : mode === "reset"
                            ? () => {
                                handleSwitchToLogin();
                                setMobileForgotStep("phone");
                              }
                            : handleClose
                      }
                      className="absolute left-0 top-0 flex h-16 w-14 items-center justify-center text-brand-charcoal/75 transition-[background-color,color,transform] duration-150 hover:bg-brand-charcoal/[0.04] hover:text-brand-charcoal active:scale-95 active:bg-brand-charcoal/[0.06] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                    >
                      <ChevronLeft className="h-6 w-6" strokeWidth={1.8} />
                    </button>
                  )}
                  <Image
                    src="/images/NIHPLOD-logo.svg"
                    alt="NIHPLOD"
                    width={120}
                    height={30}
                    sizes="120px"
                    className="h-7 w-auto object-contain"
                    priority
                  />
                </div>
              </div>

              <div className="auth-scroll flex flex-1 flex-col overflow-y-auto overscroll-contain">
                <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 pb-3 pt-5">
                  <AnimatePresence mode="wait">
                    <m.div
                      key={authSuccess ? "auth-success" : mode}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
                      className={
                        mode === "consent" && !authSuccess
                          ? "flex w-full flex-1 flex-col"
                          : authSuccess || mode === "login"
                            ? "my-auto w-full"
                            : "w-full"
                      }
                    >
                      {authSuccess ? (
                        <AuthSuccessView
                          message={authSuccess}
                          hint={isSsoLogin ? "正在返回应用…" : "正在跳转，请稍候…"}
                        />
                      ) : (
                        <>
                          {renderAuthHeader("mobile")}
                          {sessionExpired && mode === "login" && <SessionExpiredNotice />}
                          {mode === "consent" ? renderConsent("mobile") : renderForm("mobile")}
                        </>
                      )}
                    </m.div>
                  </AnimatePresence>
                </main>
              </div>

              {/* Mobile footer：不再因屏幕高度隐藏，内容不足一屏时保持在底部 */}
              <AuthCopyright className="pb-3 pt-1" />
            </m.div>
          )}
        </>
      )}
    </AnimatePresence>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-[#FBF8F1]">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-charcoal/20 border-t-brand-charcoal" />
        </div>
      }
    >
      <LoginPageContent />
    </Suspense>
  );
}
