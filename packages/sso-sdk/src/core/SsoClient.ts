/**
 * SSO Client 核心类
 *
 * 封装完整的 OAuth 2.0 授权码 + PKCE S256 流程：
 * - login(): 发起授权请求
 * - handleCallback(): 处理回调，交换 token
 * - refreshToken(): 刷新 access token（原子轮换）
 * - getUserInfo(): 获取用户信息
 * - logout(): 登出
 * - isAuthenticated(): 检查认证状态
 */

import { SsoError, mapOAuthErrorToSsoCode } from "./errors";
import { generateCodeVerifier, generateCodeChallenge, generateState } from "./pkce";
import {
  saveTokenData,
  getTokenData,
  removeTokenData,
  savePkceVerifier,
  getPkceVerifier,
  removePkceVerifier,
  saveOAuthState,
  getOAuthState,
  removeOAuthState,
  saveOAuthNonce,
  getOAuthNonce,
  removeOAuthNonce,
  saveLogoutState,
  getLogoutState,
  removeLogoutState,
  saveReturnUrl,
  getPendingRevocationTokens,
  savePendingRevocationTokens,
  saveSilentProbe,
  getSilentProbe,
  removeSilentProbe,
  clearAllSsoData,
  type TokenData,
} from "./storage";
import { validateIdToken } from "./id-token";
import { isTrustedReturnUrl, timingSafeEqualString } from "./security";
import { fetchWithTimeout } from "./http";

// ============================================
// 网络请求超时
// ============================================

// fetchWithTimeout（默认超时 10s）已收敛到 ./http（与 next/callback 共用）
/** revoke 为 best-effort，短超时避免登出等待过久 */
const REVOKE_TIMEOUT_MS = 3_000;
/**
 * 过期判定提前量（毫秒）：getAccessToken/getUserInfo 在 token 剩余有效期
 * 不足 10s 时即触发刷新，避免拿到的 token 在请求到达服务端时已过期
 */
const EXPIRY_SKEW_MS = 10_000;

// ============================================
// 类型定义
// ============================================

/**
 * Token 响应基本字段的防御性校验（fail-closed）。
 *
 * - access_token 必须为非空字符串；
 * - expires_in 必须为有限正数——否则 expires_at = NaN，本地会永久判定过期
 *   （每次 getAccessToken/getUserInfo 都触发刷新），且刷新后仍写回 NaN；
 * - requireRefreshToken=true 时 refresh_token 必须为非空字符串：
 *   主站 authorization_code 交换必然签发 refresh_token（refresh 场景按
 *   RFC 6749 §6 允许省略，调用方已做沿用旧值的回退），缺失即响应异常。
 */
function assertValidTokenResponse(data: TokenResponse, requireRefreshToken: boolean): void {
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new SsoError("token_request_failed", "Token 响应缺少 access_token");
  }
  if (
    typeof data.expires_in !== "number" ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0
  ) {
    throw new SsoError(
      "token_request_failed",
      `Token 响应 expires_in 非法: ${String(data.expires_in)}`
    );
  }
  if (requireRefreshToken && (typeof data.refresh_token !== "string" || !data.refresh_token)) {
    throw new SsoError(
      "token_request_failed",
      "Token 响应缺少 refresh_token（authorization_code 交换必须返回）"
    );
  }
}

/** SSO 客户端配置 */
export interface SsoClientConfig {
  /** OAuth Client ID（从管理后台获取） */
  clientId: string;

  /** OAuth Client Secret（从管理后台获取）
   *
   * ⚠️ 安全提醒：client_secret 不应暴露在前端代码中。
   * 对于浏览器端 SPA（Public Client），应省略此字段；SDK 会使用 PKCE 完成授权，
   * 且 token 端点不会发送 client_secret。
   * 对于 BFF/Next.js 等 Confidential Client，可传入 client_secret。
   */
  clientSecret?: string;

  /** 回调 URL（必须与注册的 redirect_uri 完全一致） */
  redirectUri: string;

  /** SSO 中心地址，如 "https://nihplod.cn" */
  ssoBaseUrl: string;

  /**
   * 允许 Discovery 文档声明跨源端点（默认 false）。
   *
   * ⚠️ 安全警告：Discovery 文档若被篡改（如中间人/反向代理劫持），攻击者可把
   * token_endpoint 指向自己的服务器窃取 authorization code / refresh_token。
   * SDK 默认校验 authorization_endpoint 必须与 ssoBaseUrl 同源、
   * token_endpoint / userinfo_endpoint 必须与 ssoBaseUrl（或 serverBaseUrl）同源，
   * 不匹配时告警并回退到默认端点。仅当 SSO 中心确实把端点托管在其他域名时
   * 才设置此开关，并自行确保 Discovery 通道可信。
   */
  allowCrossOriginDiscoveryEndpoints?: boolean;

  /** 请求的 scope（空格分隔），如 "openid profile phone" */
  scopes?: string;

  /** RP-Initiated Logout 返回地址（可选）。不传时回退到 redirectUri */
  postLogoutRedirectUri?: string;

  /**
   * 调试日志开关（默认 false）。开启后输出登录/回调/刷新/登出等关键流程日志，
   * 便于接入方定位问题（生产默认关闭，避免日志噪音）。
   */
  debug?: boolean;

  /**
   * 服务端到服务端调用的内网地址（可选，如 http://127.0.0.1:3000）。
   * 仅用于 discovery / token / userinfo / revocation 等服务器间请求；
   * 浏览器跳转（authorize、end-session）始终使用 ssoBaseUrl 公网地址。
   * 仅在 BFF/服务端场景配置；浏览器端（Public Client）不要配置。
   */
  serverBaseUrl?: string;
}

/** 用户信息 */
export interface SsoUser {
  sub: string;
  nickname?: string;
  avatar?: string;
  /** 手机号（脱敏，兼容保留的非标准 claim，新代码请使用 phone_number） */
  phone?: string;
  /** 手机号（脱敏，OIDC 标准 claim，与 phone 内容一致） */
  phone_number?: string;
  /** 生日（ISO 8601，需 birthday scope，未设置时为 null） */
  birthday?: string | null;
  membership_level?: string;
  /** 累计消费金额（单位：元，需 membership scope，与 membership_level 同源下发） */
  total_spent?: number;
  total_points?: number;
}

/** login() / getLoginUrl() 选项 */
export interface LoginOptions {
  /**
   * OIDC prompt 参数：
   * - "none"：静默探测 SSO 会话。用户在 IdP 有会话时直接回跳完成登录；
   *   无会话时 IdP 回跳 error=login_required（或 consent_required /
   *   interaction_required），handleCallback() 识别后返回 null 而不抛错
   *   （CallbackPage 默认跳回 returnUrl 并附 sso_probe=no_session）。
   *   ⚠️ 不要在页面加载时自动探测（会打扰无会话用户并消耗请求），
   *   应由用户点击等明确动作触发。
   * - "login"：强制重新认证；
   * - "consent"：强制重新授权确认。
   */
  prompt?: "none" | "login" | "consent";
}

/** prompt=none 静默探测失败时 IdP 回跳的 error 值（OIDC Core §3.1.2.6） */
const SILENT_PROBE_ERRORS = new Set(["login_required", "consent_required", "interaction_required"]);

/** Token 响应 */
export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  /**
   * authorization_code 交换主站必然返回（缺失时 handleCallback 抛
   * token_request_failed）；refresh 响应按 RFC 6749 §6 可省略，
   * 此时 SDK 沿用旧 refresh_token。
   */
  refresh_token: string;
  id_token?: string;
}

/** OIDC Discovery 文档 */
export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  introspection_endpoint: string;
  revocation_endpoint?: string;
  end_session_endpoint?: string;
  scopes_supported: string[];
  response_types_supported: string[];
  grant_types_supported: string[];
  code_challenge_methods_supported: string[];
}

// ============================================
// SsoClient
// ============================================

export class SsoClient {
  public readonly config: SsoClientConfig;
  /** 服务器间调用的基准地址（未配置 serverBaseUrl 时等于 ssoBaseUrl） */
  private readonly _serverBase: string;
  private _discovery: OidcDiscovery | null = null;
  private _discoveryFetchedAt: number = 0;
  private _refreshLock: Promise<TokenData> | null = null;
  /** Discovery 端点 origin 校验失败只告警一次（拒绝的文档不缓存，避免每次调用刷屏） */
  private _discoveryOriginWarned = false;

  /** Discovery 文档缓存 TTL（5 分钟） */
  private static readonly DISCOVERY_TTL_MS = 5 * 60 * 1000;

  /** Discovery fetch 超时（10 秒） */
  private static readonly DISCOVERY_TIMEOUT_MS = 10000;

  constructor(config: SsoClientConfig) {
    if (!config.clientId) throw new SsoError("invalid_config", "clientId 不能为空");
    if (!config.redirectUri) throw new SsoError("invalid_config", "redirectUri 不能为空");
    if (!config.ssoBaseUrl) throw new SsoError("invalid_config", "ssoBaseUrl 不能为空");

    // 规范化 ssoBaseUrl：移除末尾斜杠
    const base = config.ssoBaseUrl.replace(/\/+$/, "");
    this.config = { ...config, ssoBaseUrl: base };
    this._serverBase = (config.serverBaseUrl ?? base).replace(/\/+$/, "");
  }

  // ============================================
  // 调试日志
  // ============================================

  /**
   * 调试日志（config.debug=true 时输出，前缀 [SSO SDK]）：
   * 覆盖登录发起 / 回调结果 / 刷新失败 / 登出等关键节点，便于接入方定位问题。
   * 不会输出 token/授权码等敏感值。
   */
  debugLog(...args: unknown[]): void {
    if (this.config.debug) {
      console.warn("[SSO SDK]", ...args);
    }
  }

  // ============================================
  // 内部方法
  // ============================================

  /**
   * 校验 Discovery 文档端点 origin（防文档被篡改后 token/code 被导向攻击者服务器）：
   * - authorization_endpoint 必须与 ssoBaseUrl 同源（浏览器跳转目标）；
   * - token_endpoint / userinfo_endpoint 必须与 ssoBaseUrl 同源，
   *   或（配置了 serverBaseUrl 时）与内网地址同源。
   * 任一不匹配：告警并返回 null（上层回退到默认端点，fail-safe）。
   * 可通过 config.allowCrossOriginDiscoveryEndpoints 关闭（见配置项警告）。
   */
  private _sanitizeDiscovery(d: OidcDiscovery): OidcDiscovery | null {
    if (this.config.allowCrossOriginDiscoveryEndpoints) return d;
    const allowedOrigins = new Set<string>();
    try {
      allowedOrigins.add(new URL(this.config.ssoBaseUrl).origin);
      allowedOrigins.add(new URL(this._serverBase).origin);
    } catch {
      return null;
    }
    const sameOrigin = (endpoint: string): boolean => {
      try {
        return allowedOrigins.has(new URL(endpoint).origin);
      } catch {
        return false;
      }
    };
    // 浏览器跳转端点只允许公网 origin（内网地址用户浏览器不可达）
    const publicOrigin = new URL(this.config.ssoBaseUrl).origin;
    let authorizationOk = false;
    try {
      authorizationOk = new URL(d.authorization_endpoint).origin === publicOrigin;
    } catch {
      authorizationOk = false;
    }
    const bad: string[] = [];
    if (!authorizationOk) bad.push("authorization_endpoint");
    if (!sameOrigin(d.token_endpoint)) bad.push("token_endpoint");
    if (!sameOrigin(d.userinfo_endpoint)) bad.push("userinfo_endpoint");
    // 其余端点同样可能把凭证/浏览器跳转导向攻击者，必须一并校验 origin。
    if (d.jwks_uri && !sameOrigin(d.jwks_uri)) bad.push("jwks_uri");
    if (d.revocation_endpoint && !sameOrigin(d.revocation_endpoint)) {
      bad.push("revocation_endpoint");
    }
    if (d.introspection_endpoint && !sameOrigin(d.introspection_endpoint)) {
      bad.push("introspection_endpoint");
    }
    if (d.end_session_endpoint) {
      try {
        if (new URL(d.end_session_endpoint).origin !== publicOrigin) {
          bad.push("end_session_endpoint");
        }
      } catch {
        bad.push("end_session_endpoint");
      }
    }
    if (bad.length > 0) {
      if (!this._discoveryOriginWarned) {
        this._discoveryOriginWarned = true;
        console.warn(
          `[SSO SDK] OIDC Discovery 端点 origin 与 ssoBaseUrl/serverBaseUrl 不匹配（${bad.join(", ")}），` +
            "已回退到默认端点。若 SSO 中心确实托管跨源端点，请设置 allowCrossOriginDiscoveryEndpoints: true"
        );
      }
      return null;
    }
    return d;
  }

  /**
   * 获取 OIDC Discovery 文档（带缓存 + 超时）
   *
   * 缓存 5 分钟，超时 10 秒。
   * 失败时返回 null（上层调用方回退到硬编码默认端点）。
   */
  private async _getDiscovery(): Promise<OidcDiscovery | null> {
    const now = Date.now();

    // 命中缓存且未过期
    if (this._discovery && now - this._discoveryFetchedAt < SsoClient.DISCOVERY_TTL_MS) {
      return this._discovery;
    }

    // discovery 是服务器间调用：配置了 serverBaseUrl 时经内网拉取
    // （文档内容由 SSO 中心按公网 origin 生成，与拉取通道无关）
    const url = `${this._serverBase}/api/oauth/.well-known/openid-configuration`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), SsoClient.DISCOVERY_TIMEOUT_MS);

      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (!res.ok) {
        console.warn(`[SSO SDK] OIDC Discovery 请求失败: HTTP ${res.status}, 回退到默认端点`);
        return null;
      }

      const doc = (await res.json()) as OidcDiscovery;
      // 端点 origin 校验：不匹配的文档视为不可用，回退默认端点（不缓存）
      const sanitized = this._sanitizeDiscovery(doc);
      if (!sanitized) return null;
      this._discovery = sanitized;
      this._discoveryFetchedAt = now;
      return this._discovery;
    } catch (err) {
      console.warn(
        `[SSO SDK] OIDC Discovery 请求异常: ${err instanceof Error ? err.message : String(err)}, 回退到默认端点`
      );
      // 不清空已有缓存（即使过期也优于无数据）
      return this._discovery || null;
    }
  }

  /** 获取 authorize 端点 URL（优先 Discovery，回退默认） */
  private async _getAuthorizeEndpoint(): Promise<string> {
    const d = await this._getDiscovery();
    if (d) return d.authorization_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/authorize`;
  }

  /** 获取 token 端点 URL（服务器间调用：serverBaseUrl 直连优先，其次 Discovery，回退默认） */
  private async _getTokenEndpoint(): Promise<string> {
    if (this.config.serverBaseUrl) return `${this._serverBase}/api/oauth/token`;
    const d = await this._getDiscovery();
    if (d) return d.token_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/token`;
  }

  /** 获取 userinfo 端点 URL（服务器间调用：serverBaseUrl 直连优先，其次 Discovery，回退默认） */
  private async _getUserinfoEndpoint(): Promise<string> {
    if (this.config.serverBaseUrl) return `${this._serverBase}/api/oauth/userinfo`;
    const d = await this._getDiscovery();
    if (d) return d.userinfo_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/userinfo`;
  }

  /**
   * 开放重定向防护：仅保存相对路径或与当前页面同源的 returnUrl，
   * 其余（如 https://evil.com）忽略并告警，防止回调后跳转到钓鱼站点。
   */
  private _saveReturnUrlIfTrusted(returnUrl: string): void {
    if (isTrustedReturnUrl(returnUrl, window.location.origin)) {
      // 按 clientId 隔离存储，与 CallbackPage 读取的 key 对应
      saveReturnUrl(returnUrl, this.config.clientId);
    } else {
      console.warn(`[SSO SDK] returnUrl 未通过同源校验，已忽略: ${returnUrl}`);
    }
  }

  // ============================================
  // 公共 API
  // ============================================

  /**
   * 发起 SSO 登录
   *
   * 生成 PKCE code_verifier/code_challenge 和 state 参数，
   * 构建 authorize URL，通过 302 跳转到 SSO 登录页。
   *
   * @param returnUrl - 登录成功后的返回地址（可选，保存到 sessionStorage；
   *   仅允许相对路径或同源绝对 URL，否则忽略并告警）
   * @param options.prompt - OIDC prompt 参数。传 "none" 为静默探测：
   *   额外在存储中记录探测标记（该次请求的 state），回调无会话时
   *   handleCallback() 返回 null 而不抛错。
   *
   * ⚠️ 不要与 getLoginUrl() 混用：两者都会重新生成并覆盖 sessionStorage 中的
   * state / PKCE verifier，先调用的那次授权流程将因 state 不匹配而失败。
   * 同一次登录只使用其中一个入口。
   */
  async login(returnUrl?: string, options: LoginOptions = {}): Promise<void> {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    // OIDC nonce（256-bit 随机）：绑定 ID Token 到本次登录会话，防重放
    const nonce = generateState();

    // 保存 PKCE verifier、state 和 nonce 到 sessionStorage（整页重定向后仍可读取）
    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    // 静默探测标记：存该次请求的 state，回调凭它识别"探测无会话"
    if (options.prompt === "none") {
      saveSilentProbe(state, this.config.clientId);
    } else {
      removeSilentProbe(this.config.clientId);
    }

    if (returnUrl) {
      this._saveReturnUrlIfTrusted(returnUrl);
    }

    // 构建 authorize URL
    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    if (options.prompt) {
      params.set("prompt", options.prompt);
    }

    // 跳转
    window.location.href = `${authorizeEndpoint}?${params.toString()}`;
  }

  /**
   * 构建登录 URL（不跳转，返回 URL 字符串）
   *
   * 适用于需要手动处理跳转的场景。
   *
   * ⚠️ 不要与 login() 混用：两者都会重新生成并覆盖 sessionStorage 中的
   * state / PKCE verifier，先调用的那次授权流程将因 state 不匹配而失败。
   * 同一次登录只使用其中一个入口。
   */
  async getLoginUrl(returnUrl?: string, options: LoginOptions = {}): Promise<string> {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    // OIDC nonce（与 state 同等强度的随机值），回调时校验 ID Token 的 nonce claim
    const nonce = generateState();

    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    // 静默探测标记（与 login() 一致）：prompt=none 时记录该次请求的 state
    if (options.prompt === "none") {
      saveSilentProbe(state, this.config.clientId);
    } else {
      removeSilentProbe(this.config.clientId);
    }
    // returnUrl 按 clientId 隔离，与 login() / CallbackPage 保持一致
    if (returnUrl) this._saveReturnUrlIfTrusted(returnUrl);

    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    if (options.prompt) {
      params.set("prompt", options.prompt);
    }

    return `${authorizeEndpoint}?${params.toString()}`;
  }

  /**
   * 弹窗模式 SSO 登录
   *
   * 打开一个小窗口进行登录，认证完成后窗口自动关闭，
   * 主页面不丢失状态（适用于 SPA 中需要保持表单/浏览上下文的场景）。
   *
   * 流程：
   * 1. window.open() 打开授权 URL 到弹窗
   * 2. 用户在弹窗中完成登录
   * 3. 弹窗加载 CallbackPage 时检测到 window.opener，通过 postMessage 回传回调 URL
   * 4. 主页面收到消息后调用 handleCallback() 交换 token
   * 5. 弹窗自动关闭
   *
   * @param options - 弹窗配置
   * @param options.returnUrl - 登录成功后的返回地址
   * @param options.width - 弹窗宽度（默认 480）
   * @param options.height - 弹窗高度（默认 640）
   * @returns TokenData
   *
   * @example
   * ```typescript
   * const client = new SsoClient({ clientId: "xxx", redirectUri: "https://myapp.com/callback", ssoBaseUrl: "https://nihplod.cn" });
   * try {
   *   const tokenData = await client.loginPopup({ returnUrl: "/dashboard" });
   *   console.log("登录成功", tokenData);
   * } catch (err) {
   *   if (err instanceof SsoError && err.code === "popup_blocked") {
   *     // 弹窗被拦截，回退到同页重定向
   *     await client.login("/dashboard");
   *   }
   * }
   * ```
   */
  async loginPopup(
    options: { returnUrl?: string; width?: number; height?: number } = {}
  ): Promise<TokenData> {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    const nonce = generateState(); // OIDC nonce：回调时校验 ID Token 的 nonce claim
    const popupNonce = generateState(); // 独立的 nonce 用于 postMessage 来源验证

    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    // 保存 popup nonce 到 sessionStorage，用于 postMessage 校验
    savePkceVerifier(`${this.config.clientId}_popup_nonce`, popupNonce);

    if (options.returnUrl) {
      this._saveReturnUrlIfTrusted(options.returnUrl);
    }

    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    // 弹窗 nonce：回调页通过 postMessage 回传，主窗口校验防伪造
    params.set("popup_nonce", popupNonce);

    const width = options.width || 480;
    const height = options.height || 640;
    const left = Math.max(0, (window.screen.width - width) / 2);
    const top = Math.max(0, (window.screen.height - height) / 2);

    const popupFeatures = [
      `width=${width}`,
      `height=${height}`,
      `left=${Math.round(left)}`,
      `top=${Math.round(top)}`,
      "resizable=yes",
      "scrollbars=yes",
      "status=yes",
    ].join(",");

    const popup = window.open(
      `${authorizeEndpoint}?${params.toString()}`,
      "nihplod_sso_popup",
      popupFeatures
    );

    if (!popup) {
      removePkceVerifier(this.config.clientId);
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(`${this.config.clientId}_popup_nonce`);
      throw new SsoError("popup_blocked", "弹窗被浏览器拦截，请允许弹窗后重试");
    }

    // 计算 redirect_uri 的 origin，用于 postMessage 来源校验
    const redirectUriOrigin = new URL(this.config.redirectUri).origin;

    try {
      // 聚焦弹窗
      popup.focus();

      return await new Promise<TokenData>((resolve, reject) => {
        let completed = false;

        const handleMessage = (event: MessageEvent) => {
          if (completed) return;
          // 校验消息来源：必须来自 redirect_uri 对应的子项目 origin（回调页运行位置）
          if (event.origin !== redirectUriOrigin) return;
          if (event.source !== popup) return;
          if (!event.data || event.data.type !== "nihplod_sso_popup_callback") return;
          if (!event.data.callbackUrl) return;

          // 校验 popup nonce：防止伪造的 postMessage（fail-closed：本地 nonce 缺失同样拒绝）
          const savedNonce = getPkceVerifier(`${this.config.clientId}_popup_nonce`);
          if (!savedNonce || !timingSafeEqualString(event.data.nonce ?? "", savedNonce)) return;
          removePkceVerifier(`${this.config.clientId}_popup_nonce`);

          // 回 ACK：回调页会每 500ms 重发直到收到 ACK（或超时提示手动关闭），
          // 防止主窗口监听未挂载时消息丢失导致弹窗悬挂
          try {
            (event.source as Window | null)?.postMessage(
              { type: "nihplod_sso_popup_ack", nonce: savedNonce },
              event.origin
            );
          } catch {
            // ACK 失败不影响主流程（弹窗会超时提示手动关闭）
          }

          completed = true;
          cleanup();

          if (popup && !popup.closed) {
            popup.close();
          }

          this.handleCallback(event.data.callbackUrl)
            .then((tokenData) => {
              // prompt=none 静默探测在弹窗模式不支持（loginPopup 不带 prompt），
              // null 结果视为探测无会话
              if (tokenData === null) {
                reject(new SsoError("not_authenticated", "SSO 会话不存在（静默探测无会话）"));
                return;
              }
              resolve(tokenData);
            })
            .catch(reject);
        };

        const pollTimer = setInterval(() => {
          if (popup.closed) {
            if (!completed) {
              completed = true;
              cleanup();
              reject(new SsoError("popup_closed", "登录窗口已关闭"));
            }
          }
        }, 500);
        const timeoutTimer = setTimeout(
          () => {
            if (completed) return;
            completed = true;
            cleanup();
            if (!popup.closed) popup.close();
            reject(new SsoError("popup_timeout", "登录超时，请重试"));
          },
          5 * 60 * 1000
        );

        const cleanup = () => {
          clearInterval(pollTimer);
          clearTimeout(timeoutTimer);
          window.removeEventListener("message", handleMessage);
          removePkceVerifier(`${this.config.clientId}_popup_nonce`);
        };

        window.addEventListener("message", handleMessage);
      });
    } catch (err) {
      removePkceVerifier(this.config.clientId);
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(`${this.config.clientId}_popup_nonce`);
      throw err;
    }
  }

  /**
   * 处理 OAuth 回调
   *
   * 解析回调 URL，校验 state 参数，用授权码交换 token。
   * 成功后 token 自动保存到 token 存储（默认 sessionStorage，可通过 setTokenStorage 定制）。
   *
   * @param callbackUrl - 完整的回调 URL（window.location.href）
   * @returns TokenData；prompt=none 静默探测且无 SSO 会话时返回 null
   *   （IdP 回跳 login_required / consent_required / interaction_required
   *   且回调 state 与探测标记匹配），此时临时数据已清理，调用方按"未登录"处理即可
   */
  async handleCallback(callbackUrl: string): Promise<TokenData | null> {
    const url = new URL(callbackUrl);
    const params = url.searchParams;

    // 检查错误（SSO 中心按 OAuth 2.0 规范回传 error 参数）
    const error = params.get("error");
    if (error) {
      // 静默探测（prompt=none）无会话：IdP 以 error 回跳属预期结果而非异常。
      // 要求回调 state 与登录 state、探测标记三者一致（常量时间比较），
      // 防止伪造的 error 回调被当作探测结果
      const returnedErrorState = params.get("state");
      const probeState = getSilentProbe(this.config.clientId);
      const savedStateForProbe = getOAuthState(this.config.clientId);
      if (
        SILENT_PROBE_ERRORS.has(error) &&
        probeState &&
        savedStateForProbe &&
        timingSafeEqualString(savedStateForProbe, returnedErrorState ?? "") &&
        timingSafeEqualString(probeState, returnedErrorState ?? "")
      ) {
        // 清除本次探测的全部临时数据（state/nonce/verifier/标记），返回 null
        removeOAuthState(this.config.clientId);
        removeOAuthNonce(this.config.clientId);
        removePkceVerifier(this.config.clientId);
        removeSilentProbe(this.config.clientId);
        return null;
      }
      // 授权已失败，本次流程的临时数据（state/verifier/nonce/探测标记）不再有用，一并清理避免残留
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      const desc = params.get("error_description") || error;
      throw new SsoError(mapOAuthErrorToSsoCode(error), `授权失败: ${desc}`);
    }

    const code = params.get("code");
    const returnedState = params.get("state");

    if (!code) {
      // 缺 code 的回调无法继续，清理临时数据避免残留
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      throw new SsoError("token_request_failed", "回调 URL 中缺少 authorization code");
    }

    // 校验 state 参数（CSRF 防护，常量时间比较）
    const savedState = getOAuthState(this.config.clientId);
    if (!savedState || !timingSafeEqualString(savedState, returnedState ?? "")) {
      // state 不匹配：state 与 verifier 一并清除，避免残留半套临时数据
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      throw new SsoError("state_mismatch", "State 参数不匹配，可能存在 CSRF 攻击");
    }

    // RFC 9207：校验授权响应中的 iss，防止混合 IdP / 错误 IdP 的回调被本应用接受。
    // 仅在响应携带 iss 时校验；以 Discovery 的 issuer 为准，回退 ssoBaseUrl。
    const returnedIss = params.get("iss");
    if (returnedIss) {
      const discovery = await this._getDiscovery();
      const expectedIssuer = (discovery?.issuer || this.config.ssoBaseUrl).replace(/\/+$/, "");
      if (returnedIss.replace(/\/+$/, "") !== expectedIssuer) {
        removeOAuthState(this.config.clientId);
        removeOAuthNonce(this.config.clientId);
        removePkceVerifier(this.config.clientId);
        removeSilentProbe(this.config.clientId);
        throw new SsoError("issuer_mismatch", "授权响应 issuer 不匹配，可能存在 IdP 混叠攻击");
      }
    }

    // state 校验通过：读取登录时保存的 OIDC nonce（validateIdToken 时 fail-closed 校验，
    // 成功后才随 state/verifier 一并清除——验签失败重试仍需它）
    const expectedNonce = getOAuthNonce(this.config.clientId) ?? undefined;

    // 获取 code_verifier
    const verifier = getPkceVerifier(this.config.clientId);
    if (!verifier) {
      throw new SsoError("pkce_required", "code_verifier 不存在（可能已过期或来自其他标签页）");
    }

    // 交换 token
    const tokenEndpoint = await this._getTokenEndpoint();
    const body = new URLSearchParams();
    body.set("grant_type", "authorization_code");
    body.set("code", code);
    body.set("code_verifier", verifier);
    body.set("client_id", this.config.clientId);
    body.set("redirect_uri", this.config.redirectUri);
    if (this.config.clientSecret) {
      body.set("client_secret", this.config.clientSecret);
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch (err) {
      throw new SsoError("network_error", "网络请求失败", err);
    }

    if (!res.ok) {
      // 授权码已被消费（一次性），即使重试同一回调也只会再次得到 invalid_grant，
      // 因此与 error-param 路径一致清除本次流程的全部临时数据
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      let errData: Record<string, unknown> = {};
      try {
        errData = await res.json();
      } catch {
        /* ignore */
      }
      const serverError = (errData.error as string) || "";
      throw new SsoError(
        mapOAuthErrorToSsoCode(serverError),
        (errData.error_description as string) || `Token 请求失败: HTTP ${res.status}`
      );
    }

    // 先解析响应体，成功后再清除 state 和 verifier：
    // 若 JSON 畸形导致解析抛错，保留 state/verifier 允许用户重试回调
    const data: TokenResponse = await res.json();

    // 防御性校验：refresh_token 缺失或 expires_in 非法时 fail-closed 抛错，
    // 不保存半截 token 数据（authorization_code 交换主站必然签发 refresh_token）
    assertValidTokenResponse(data, true);

    // OIDC：请求 scope 含 openid 时，token 响应必须包含 id_token。
    // 缺失时 nonce/at_hash/签名均无从校验，直接 fail-closed 拒绝而不是静默降级。
    const requestedScopes = (this.config.scopes || "openid profile").split(" ").filter(Boolean);
    if (requestedScopes.includes("openid") && !data.id_token) {
      // 授权码已消费、重试必然得到相同结果，临时数据（state/verifier/nonce）一并清除
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      removeTokenData(this.config.clientId);
      throw new SsoError("id_token_invalid", "Token 响应缺少 id_token（scope 含 openid 时必需）");
    }

    // OIDC：验证 ID Token 签名、基本声明及 at_hash
    if (data.id_token) {
      try {
        await validateIdToken(
          data.id_token,
          data.access_token,
          this.config.ssoBaseUrl,
          this.config.clientId,
          { expectedNonce }
        );
      } catch (err) {
        // 验证失败：不保存任何 token，防止伪造 ID Token
        removeTokenData(this.config.clientId);
        throw err;
      }
    }

    // 全部校验通过后清除 state、nonce 和 verifier（一次性临时数据）。
    // 推迟到验签之后：若 JWKS 暂时不可达导致验签失败，
    // 保留 state/verifier/nonce，用户刷新回调页即可重试
    removeOAuthState(this.config.clientId);
    removeOAuthNonce(this.config.clientId);
    removePkceVerifier(this.config.clientId);
    removeSilentProbe(this.config.clientId);

    const now = Date.now();
    const tokenData: TokenData = {
      access_token: data.access_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      refresh_token: data.refresh_token,
      id_token: data.id_token,
      issued_at: now,
      expires_at: now + data.expires_in * 1000,
    };

    saveTokenData(tokenData, this.config.clientId);
    this.debugLog("handleCallback: token 交换成功", { clientId: this.config.clientId });
    return tokenData;
  }

  /**
   * 刷新 Access Token
   *
   * 使用 refresh_token 换取新的 access_token。
   * 采用互斥锁防止并发刷新。
   * 支持 Refresh Token 原子轮换。
   */
  async refreshToken(): Promise<TokenData> {
    // 互斥锁：避免并发刷新
    if (this._refreshLock) return this._refreshLock;

    this._refreshLock = this._doRefreshToken();
    try {
      return await this._refreshLock;
    } finally {
      this._refreshLock = null;
    }
  }

  private async _doRefreshToken(): Promise<TokenData> {
    const current = getTokenData(this.config.clientId);
    if (!current?.refresh_token) {
      throw new SsoError("no_refresh_token", "没有可用的 refresh_token");
    }

    const tokenEndpoint = await this._getTokenEndpoint();
    const body = new URLSearchParams();
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", current.refresh_token);
    body.set("client_id", this.config.clientId);
    if (this.config.clientSecret) {
      body.set("client_secret", this.config.clientSecret);
    }

    let res: Response | null = null;
    let lastErr: unknown;
    try {
      res = await fetchWithTimeout(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch (err) {
      lastErr = err;
    }
    if (lastErr || !res) {
      throw new SsoError("network_error", "刷新 Token 网络请求失败", lastErr);
    }

    if (!res.ok) {
      let errData: Record<string, unknown> = {};
      try {
        errData = await res.json();
      } catch {
        /* ignore */
      }
      const errorCode = (errData.error as string) || "";
      // 仅明确的 invalid_grant（refresh_token 已被撤销/过期）才清除本地登录态；
      // 网关/WAF 返回的 401（响应体无 OAuth error 字段）保留 token 按可重试处理，
      // 避免一次网络抖动把用户静默登出（重试上限由上层 SsoProvider 计数控制）
      if (errorCode === "invalid_grant") {
        removeTokenData(this.config.clientId);
      }
      this.debugLog("refreshToken: 刷新失败", { status: res.status, error: errorCode });
      if (!errorCode && res.status === 401) {
        throw new SsoError("sso_server_error", "刷新 Token 失败（网关异常），请稍后重试");
      }
      throw new SsoError(
        mapOAuthErrorToSsoCode(errorCode, "refresh"),
        (errData.error_description as string) || `刷新 Token 失败: HTTP ${res.status}`
      );
    }

    const data: TokenResponse = await res.json();

    // 防御性校验：refresh 响应可省略 refresh_token（沿用旧值），
    // 但 access_token / expires_in 必须合法，否则 expires_at 为 NaN 永久判过期
    assertValidTokenResponse(data, false);

    if (data.id_token) {
      try {
        // refresh 流程不传 expectedNonce：原始 nonce 是一次性的，登录成功后已删除。
        // refresh 签发的 ID Token 按 OIDC Core §12.2 不得携带 nonce；
        // validateIdToken 现已 fail-closed 拒绝任何携带 nonce 但无期望值的 token，
        // 因此此处无需传值也不会误伤合法 refresh 响应
        await validateIdToken(
          data.id_token,
          data.access_token,
          this.config.ssoBaseUrl,
          this.config.clientId
        );
      } catch (err) {
        removeTokenData(this.config.clientId);
        throw err;
      }
    }

    const now = Date.now();
    const tokenData: TokenData = {
      access_token: data.access_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      // RFC 6749 §6：刷新响应可省略 refresh_token，此时沿用旧值
      refresh_token: data.refresh_token || current.refresh_token,
      id_token: data.id_token,
      issued_at: now,
      expires_at: now + data.expires_in * 1000,
    };

    saveTokenData(tokenData, this.config.clientId);
    return tokenData;
  }

  /**
   * 获取用户信息
   *
   * 若 access_token 已过期则自动刷新后再请求。
   */
  async getUserInfo(): Promise<SsoUser> {
    let tokenData = getTokenData(this.config.clientId);

    if (!tokenData) {
      throw new SsoError("not_authenticated", "未登录");
    }

    // 若已过期（含 10s 提前量：避免返回即将过期的 token），先刷新
    if (Date.now() >= tokenData.expires_at - EXPIRY_SKEW_MS) {
      tokenData = await this.refreshToken();
    }

    const userinfoEndpoint = await this._getUserinfoEndpoint();

    let res: Response;
    try {
      res = await fetchWithTimeout(userinfoEndpoint, {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
        },
      });
    } catch (err) {
      throw new SsoError("network_error", "获取用户信息网络请求失败", err);
    }

    if (!res.ok) {
      if (res.status === 401) {
        removeTokenData(this.config.clientId);
        throw new SsoError("not_authenticated", "Token 已失效");
      }
      throw new SsoError("userinfo_failed", `获取用户信息失败: HTTP ${res.status}`);
    }

    return (await res.json()) as SsoUser;
  }

  /**
   * 获取当前 access_token
   *
   * 若已过期则自动刷新。用于子项目自行发起 API 请求时获取 Bearer token。
   * 若无 token 返回 null；若刷新失败则抛出错误（与 getUserInfo 行为一致）。
   */
  async getAccessToken(): Promise<string | null> {
    let tokenData = getTokenData(this.config.clientId);
    if (!tokenData) return null;

    if (Date.now() >= tokenData.expires_at - EXPIRY_SKEW_MS) {
      tokenData = await this.refreshToken();
    }

    return tokenData.access_token;
  }

  /**
   * 检查是否已认证（不发起网络请求）
   *
   * 仅检查本地是否存在未过期的 access_token。
   * 故意不做 EXPIRY_SKEW_MS 提前量：这是同步的 UI 提示判定（是否显示"已登录"），
   * 提前 10s 翻转 false 会让调用方在 token 仍有效时误显示未登录；真正发请求的
   * getAccessToken/getUserInfo 已带提前量。
   */
  isAuthenticated(): boolean {
    const tokenData = getTokenData(this.config.clientId);
    if (!tokenData) return false;
    return Date.now() < tokenData.expires_at;
  }

  /**
   * 登出
   *
   * 清除本地所有 token 和临时数据，并尝试撤销服务端 refresh_token。
   * @param redirectToSso - 是否重定向到 SSO 登出页（默认 false）。
   *   为 true 时携带 state 参数（已保存到 sessionStorage），
   *   回跳页面应调用 validateLogoutState() 校验防登出 CSRF。
   */
  async logout(redirectToSso: boolean = false): Promise<void> {
    const tokenData = getTokenData(this.config.clientId);
    const idTokenHint = tokenData?.id_token;
    const refreshTokens = [
      ...new Set([
        ...getPendingRevocationTokens(this.config.clientId),
        ...(tokenData?.refresh_token ? [tokenData.refresh_token] : []),
      ]),
    ];
    const failedTokens: string[] = [];

    clearAllSsoData(this.config.clientId);
    this.debugLog("logout: 本地数据已清除", {
      clientId: this.config.clientId,
      redirectToSso,
    });

    for (const refreshToken of refreshTokens) {
      let revoked = false;
      try {
        const discovery = this.config.serverBaseUrl ? null : await this._getDiscovery();
        const revokeUrl = this.config.serverBaseUrl
          ? `${this._serverBase}/api/oauth/revoke`
          : discovery?.revocation_endpoint || `${this.config.ssoBaseUrl}/api/oauth/revoke`;
        const revokeBody = new URLSearchParams({
          token: refreshToken,
          token_type_hint: "refresh_token",
          client_id: this.config.clientId,
        });
        if (this.config.clientSecret) {
          revokeBody.set("client_secret", this.config.clientSecret);
        }
        const doRevoke = () =>
          fetchWithTimeout(
            revokeUrl,
            {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: revokeBody.toString(),
            },
            REVOKE_TIMEOUT_MS
          );
        let res = await doRevoke();
        if (!res.ok && (res.status >= 500 || res.status === 429)) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          res = await doRevoke();
        }
        revoked = res.ok;
        if (!revoked) {
          this.debugLog("logout: 服务端撤销 refresh_token 失败", { status: res.status });
        }
      } catch {
        revoked = false;
      }
      if (!revoked) failedTokens.push(refreshToken);
    }
    savePendingRevocationTokens(this.config.clientId, failedTokens);
    const revocationFailed = failedTokens.length > 0;

    if (redirectToSso) {
      const discovery = await this._getDiscovery();
      const endSessionEndpoint =
        discovery?.end_session_endpoint || `${this.config.ssoBaseUrl}/api/oauth/end-session`;
      const logoutUrl = new URL(endSessionEndpoint);
      logoutUrl.searchParams.set("client_id", this.config.clientId);
      const postLogoutUri = this.config.postLogoutRedirectUri || this.config.redirectUri;
      if (postLogoutUri) {
        logoutUrl.searchParams.set("post_logout_redirect_uri", postLogoutUri);
      }
      if (idTokenHint) {
        logoutUrl.searchParams.set("id_token_hint", idTokenHint);
      }
      const state = generateState();
      saveLogoutState(state, this.config.clientId);
      logoutUrl.searchParams.set("state", state);
      if (revocationFailed) {
        console.warn("[SSO SDK] 本站 refresh_token 撤销未确认；仍继续执行 SSO 全局登出");
      }
      window.location.href = logoutUrl.toString();
      return;
    }

    if (revocationFailed) {
      throw new SsoError(
        "revocation_failed",
        "本站登录数据已清除，但服务端凭证撤销未确认，请重试或联系管理员"
      );
    }
  }

  /**
   * 校验 RP-Initiated Logout 回跳的 state 参数（登出 CSRF 防护）
   *
   * 在 post_logout_redirect_uri 指向的页面加载时调用；
   * 仅在 URL 携带 state 且与 logout(redirectToSso=true) 保存的值一致时返回 true，
   * 校验后清除已保存的 logout state（一次性）。
   *
   * @param url - 当前页面完整 URL（window.location.href）
   *
   * @example
   * ```typescript
   * if (sso.validateLogoutState(window.location.href)) {
   *   // 来自 SSO 登出的可信回跳
   * }
   * ```
   */
  validateLogoutState(url: string): boolean {
    const returnedState = new URL(url).searchParams.get("state");
    if (!returnedState) return false;
    const savedState = getLogoutState(this.config.clientId);
    if (!savedState) return false;
    if (!timingSafeEqualString(savedState, returnedState)) return false;
    // 校验通过：logout state 为一次性临时数据，立即清除
    removeLogoutState(this.config.clientId);
    return true;
  }

  /**
   * 获取 OIDC Discovery 文档
   *
   * 用于调试和获取 SSO 中心完整配置。
   * 可能返回 null（当 Discovery 端点不可达且无缓存时）。
   */
  async getDiscovery(): Promise<OidcDiscovery | null> {
    return this._getDiscovery();
  }
}
