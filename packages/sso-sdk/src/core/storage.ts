/**
 * Token 存储抽象层
 *
 * 分两类存储：
 * - Token 数据：默认使用 sessionStorage（标签页级持久化）。登录回调后 CallbackPage
 *   默认整页跳转，内存存储会丢失登录态，因此默认改为 sessionStorage：
 *   整页跳转与刷新后登录态保留，关闭标签页自动清除；SSR / 隐私模式写入失败时
 *   降级为内存 Map。对需要多 Tab 共享 token 或 BFF/Confidential Client 场景，
 *   可通过 setTokenStorage() 注入 localStorage 实现（如 createSecureStorage({ persist: true })）。
 * - 临时数据（PKCE verifier / state / OIDC nonce / returnUrl / popup nonce）：必须跨整页重定向存活
 *   （login() 会 302 跳转到 SSO 中心再回来），因此默认写入 sessionStorage；
 *   SSR 等无 sessionStorage 环境自动降级为内存 Map。
 *
 * 多 client 隔离：
 * - token / state / return_url 均支持按 clientId 隔离 key
 * - 不传 clientId 时使用全局 key，保持向后兼容
 */

/** Token 数据 */
export interface TokenData {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  id_token?: string;

  /** Token 签发时间（epoch ms），用于计算过期 */
  issued_at: number;

  /** 访问令牌实际过期时间（epoch ms）= issued_at + expires_in * 1000 */
  expires_at: number;
}

/** 存储接口 */
export interface TokenStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  /**
   * 可选：枚举当前存储中的 key（不含 SDK 内部前缀）。
   * 供 clearAllSsoData() 清理 client 级残留（`token:<clientId>` 等）。
   * 自定义存储若不实现，clearAllSsoData() 仅能按已知 key 清理。
   */
  keys?(): string[];
}

/** 默认 localStorage/sessionStorage key 前缀 */
const STORAGE_PREFIX = "nihplod_sso_";

/** 常量 key 名称 */
const TOKEN_KEY = "token";
const VERIFIER_KEY_PREFIX = "pkce_verifier_";
const STATE_KEY = "oauth_state";
const NONCE_KEY = "oidc_nonce";
const RETURN_URL_KEY = "return_url";
const LOGOUT_STATE_KEY = "logout_state";
// 静默登录探测标记（prompt=none 发起的 authorize 请求所携带的 state）
const SILENT_PROBE_KEY = "silent_probe";
const PENDING_REVOCATION_KEY = "pending_revocation";

function buildKey(base: string, clientId?: string): string {
  return clientId ? `${base}:${clientId}` : base;
}

/**
 * 浏览器 localStorage 实现
 *
 * 适用于：
 * - Next.js BFF / Confidential Client（refresh_token 不直接暴露给浏览器）。
 * - 需要多 Tab 共享 token 的场景。
 *
 * 注意：Public Client 在浏览器中直接存储 refresh_token 会增加 XSS 风险，
 * 建议改用内存存储或 Service Worker 封装。
 */
const localStorageAdapter: TokenStorage = {
  get(key: string) {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(STORAGE_PREFIX + key);
    } catch {
      // 沙箱 iframe / 禁用存储等场景访问 localStorage 会抛 SecurityError
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(STORAGE_PREFIX + key, value);
    } catch (err) {
      // QuotaExceededError / SecurityError 等写入失败不应中断登录流程
      console.warn(
        `[SSO SDK] localStorage 写入失败（${err instanceof Error ? err.name : String(err)}），数据未持久化`
      );
    }
  },
  remove(key: string) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {
      // 忽略存储不可用
    }
  },
  keys() {
    try {
      if (typeof localStorage === "undefined") return [];
      const result: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(STORAGE_PREFIX)) result.push(key.slice(STORAGE_PREFIX.length));
      }
      return result;
    } catch {
      return [];
    }
  },
};

/**
 * 浏览器 sessionStorage 实现
 *
 * 同时承担两个角色：
 * - Token 数据的默认存储：整页重定向（CallbackPage 默认行为）与页面刷新后
 *   登录态仍保留；sessionStorage 随标签页关闭自动清除，且不跨 Tab 共享，
 *   比 localStorage 缩小了 XSS 窃取 refresh_token 的暴露面。
 * - 临时数据（PKCE verifier / state / returnUrl / popup nonce）专用：
 *   必须跨整页重定向存活，不能放模块级内存。
 * SSR / 隐私模式写入失败时降级为内存 Map，保证不抛异常。
 */
function createSessionStorageAdapter(): TokenStorage {
  const fallback = new Map<string, string>();
  return {
    get(key: string) {
      try {
        if (typeof sessionStorage !== "undefined") {
          return sessionStorage.getItem(STORAGE_PREFIX + key) ?? fallback.get(key) ?? null;
        }
      } catch {
        // 沙箱 iframe / 禁用存储：退化为内存 fallback
      }
      return fallback.get(key) ?? null;
    },
    set(key: string, value: string) {
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(STORAGE_PREFIX + key, value);
          return;
        }
      } catch {
        // 隐私模式等场景写入失败时降级到内存
      }
      fallback.set(key, value);
    },
    remove(key: string) {
      fallback.delete(key);
      try {
        if (typeof sessionStorage === "undefined") return;
        sessionStorage.removeItem(STORAGE_PREFIX + key);
      } catch {
        // 忽略存储不可用
      }
    },
    keys() {
      const result = new Set<string>(fallback.keys());
      try {
        if (typeof sessionStorage !== "undefined") {
          for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (key?.startsWith(STORAGE_PREFIX)) result.add(key.slice(STORAGE_PREFIX.length));
          }
        }
      } catch {
        // 存储不可用：仅返回 fallback
      }
      return [...result];
    },
  };
}

/** 临时数据存储（跨整页重定向存活），独立于 token 存储，不受 setTokenStorage() 影响 */
const _transient: TokenStorage = createSessionStorageAdapter();

/**
 * 创建存储实现
 *
 * @param options.persist 是否持久化到 localStorage。默认 false（sessionStorage）。
 *   - false（默认）：sessionStorage，标签页级持久化（刷新/整页跳转后登录态保留，
 *     关闭标签页即清除），多 Tab 间不共享；隐私模式等写入失败时降级为内存。
 *   - true：localStorage，多 Tab 共享、关闭浏览器后仍保留。
 *   ⚠️ 安全警告：persist=true 会将 refresh_token 明文写入 localStorage，
 *   任何 XSS 均可在不被检测的情况下读取。仅在 BFF/Confidential Client
 *   且 refresh_token 不直接暴露给浏览器的场景下使用。
 */
export function createSecureStorage(options: { persist?: boolean } = {}): TokenStorage {
  return options.persist ? localStorageAdapter : createSessionStorageAdapter();
}

/**
 * 默认 token 存储：sessionStorage（标签页级持久化），SSR/隐私模式降级为内存。
 * 可通过 setTokenStorage() 覆盖。
 */
let _storage: TokenStorage = createSessionStorageAdapter();

/**
 * 设置自定义存储实现
 */
export function setTokenStorage(storage: TokenStorage): void {
  _storage = storage;
}

/**
 * 获取当前存储实现
 */
export function getTokenStorage(): TokenStorage {
  return _storage;
}

// ============================================
// Token 存取
// ============================================

export function saveTokenData(data: TokenData, clientId?: string): void {
  _storage.set(buildKey(TOKEN_KEY, clientId), JSON.stringify(data));
}

export function getTokenData(clientId?: string): TokenData | null {
  const raw = _storage.get(buildKey(TOKEN_KEY, clientId));
  if (!raw) return null;
  try {
    // 过期不物理删除：refresh_token 通常比 access_token 长寿，
    // 删除会同时丢弃 refresh_token 使刷新路径失效。
    // 是否过期由调用方依据 expires_at 判断（isAuthenticated / getUserInfo 等）。
    return JSON.parse(raw) as TokenData;
  } catch {
    return null;
  }
}

export function removeTokenData(clientId?: string): void {
  _storage.remove(buildKey(TOKEN_KEY, clientId));
}

/** 登出后仍需服务端撤销的 refresh token；与认证 token 分离，避免本地登录态复活。 */
export function getPendingRevocationTokens(clientId: string): string[] {
  try {
    const parsed = JSON.parse(_transient.get(buildKey(PENDING_REVOCATION_KEY, clientId)) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((token): token is string => typeof token === "string" && !!token)
      : [];
  } catch {
    return [];
  }
}

export function savePendingRevocationTokens(clientId: string, tokens: string[]): void {
  const unique = [...new Set(tokens.filter(Boolean))].slice(-20);
  const key = buildKey(PENDING_REVOCATION_KEY, clientId);
  if (unique.length === 0) _transient.remove(key);
  else _transient.set(key, JSON.stringify(unique));
}

export function removePendingRevocationTokens(clientId: string): void {
  _transient.remove(buildKey(PENDING_REVOCATION_KEY, clientId));
}

// ============================================
// PKCE 临时数据存取（transient：sessionStorage，跨整页重定向存活）
// ============================================

export function savePkceVerifier(clientId: string, verifier: string): void {
  _transient.set(VERIFIER_KEY_PREFIX + clientId, verifier);
}

export function getPkceVerifier(clientId: string): string | null {
  return _transient.get(VERIFIER_KEY_PREFIX + clientId);
}

export function removePkceVerifier(clientId: string): void {
  _transient.remove(VERIFIER_KEY_PREFIX + clientId);
}

// ============================================
// State 参数存取（transient）
// ============================================

export function saveOAuthState(state: string, clientId?: string): void {
  _transient.set(buildKey(STATE_KEY, clientId), state);
}

export function getOAuthState(clientId?: string): string | null {
  return _transient.get(buildKey(STATE_KEY, clientId));
}

export function removeOAuthState(clientId?: string): void {
  _transient.remove(buildKey(STATE_KEY, clientId));
}

// ============================================
// OIDC nonce 存取（transient，ID Token 重放防护）
// ============================================

export function saveOAuthNonce(nonce: string, clientId?: string): void {
  _transient.set(buildKey(NONCE_KEY, clientId), nonce);
}

export function getOAuthNonce(clientId?: string): string | null {
  return _transient.get(buildKey(NONCE_KEY, clientId));
}

export function removeOAuthNonce(clientId?: string): void {
  _transient.remove(buildKey(NONCE_KEY, clientId));
}

// ============================================
// Logout State 存取（transient，RP-Initiated Logout CSRF 防护）
// ============================================

export function saveLogoutState(state: string, clientId?: string): void {
  _transient.set(buildKey(LOGOUT_STATE_KEY, clientId), state);
}

export function getLogoutState(clientId?: string): string | null {
  return _transient.get(buildKey(LOGOUT_STATE_KEY, clientId));
}

export function removeLogoutState(clientId?: string): void {
  _transient.remove(buildKey(LOGOUT_STATE_KEY, clientId));
}

// ============================================
// 返回 URL 存取（transient）
// ============================================
export function saveReturnUrl(url: string, clientId?: string): void {
  _transient.set(buildKey(RETURN_URL_KEY, clientId), url);
}

export function getReturnUrl(clientId?: string): string | null {
  return _transient.get(buildKey(RETURN_URL_KEY, clientId));
}

export function removeReturnUrl(clientId?: string): void {
  _transient.remove(buildKey(RETURN_URL_KEY, clientId));
}

// ============================================
// 静默登录探测标记存取（transient，prompt=none）
// ============================================
// 存的是该次探测 authorize 请求的 state 值，回调时用于匹配
// （只有 state 与标记一致才按"探测无会话"处理，防伪造回调）

export function saveSilentProbe(state: string, clientId?: string): void {
  _transient.set(buildKey(SILENT_PROBE_KEY, clientId), state);
}

export function getSilentProbe(clientId?: string): string | null {
  return _transient.get(buildKey(SILENT_PROBE_KEY, clientId));
}

export function removeSilentProbe(clientId?: string): void {
  _transient.remove(buildKey(SILENT_PROBE_KEY, clientId));
}

// ============================================
// 清理所有 SSO 数据
// ============================================

export function clearAllSsoData(clientId?: string): void {
  if (clientId) {
    removeTokenData(clientId);
    removePendingRevocationTokens(clientId);
    removeOAuthState(clientId);
    removeOAuthNonce(clientId);
    removeReturnUrl(clientId);
    removeLogoutState(clientId);
    removeSilentProbe(clientId);
    removePkceVerifier(clientId);
    // popup nonce 复用 verifier key 空间（`${clientId}_popup_nonce`）
    removePkceVerifier(`${clientId}_popup_nonce`);
    return;
  }

  removeTokenData();
  removeOAuthState();
  removeOAuthNonce();
  removeReturnUrl();
  removeLogoutState();
  removeSilentProbe();

  // 无参调用必须清理全部 client 级残留（token:<clientId>、oauth_state:<clientId>、
  // oidc_nonce:<clientId>、return_url:<clientId>、pkce_verifier_<clientId> 等）。
  // 枚举浏览器存储中所有带前缀的 key：从原生存储、临时数据存储与 token 存储同时移除，
  // 且访问存储属性本身也要 try/catch（沙箱 iframe 下会抛 SecurityError）。
  const stores: Storage[] = [];
  try {
    if (typeof sessionStorage !== "undefined") stores.push(sessionStorage);
  } catch {
    /* 存储不可用 */
  }
  try {
    if (typeof localStorage !== "undefined") stores.push(localStorage);
  } catch {
    /* 存储不可用 */
  }

  const abstractKeys = new Set<string>();
  for (const store of stores) {
    const keys: string[] = [];
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
      }
    } catch {
      continue;
    }
    for (const key of keys) {
      abstractKeys.add(key.slice(STORAGE_PREFIX.length));
      try {
        store.removeItem(key);
      } catch {
        /* 忽略 */
      }
    }
  }

  // 适配器级枚举：覆盖自定义 TokenStorage / 内存 fallback 中的 client 级 key
  // （这些 key 不在浏览器存储中，仅靠上方枚举无法发现）
  for (const store of [_transient, _storage]) {
    try {
      for (const key of store.keys?.() ?? []) abstractKeys.add(key);
    } catch {
      /* 忽略自定义实现异常 */
    }
  }

  for (const key of abstractKeys) {
    _transient.remove(key);
    _storage.remove(key);
  }
}

/**
 * 清理指定 clientId 列表的 PKCE verifier
 *
 * 适用于非浏览器环境或已知 clientId 场景。
 */
export function clearVerifiersForClients(clientIds: string[]): void {
  for (const clientId of clientIds) {
    _transient.remove(VERIFIER_KEY_PREFIX + clientId);
  }
}
