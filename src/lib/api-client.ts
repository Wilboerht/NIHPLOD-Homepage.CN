/**
 * 统一 API 客户端
 * 封装 fetch 逻辑，统一处理认证、错误、响应解析、CSRF Token
 */

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class ApiError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: unknown;
  /**
   * 响应体顶层 `data`（部分接口在失败时用它携带可操作状态，
   * 如登录接口的 `{ totpRequired: true }`）。调用方需要读取该字段。
   */
  public readonly data?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown, data?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
    this.data = data;
  }
}

/** 安全读取 ApiError.data.totpRequired 等布尔标记 */
export function getErrorDataFlag(error: unknown, key: string): boolean {
  if (!(error instanceof ApiError)) return false;
  const data = error.data;
  if (!data || typeof data !== "object") return false;
  return (data as Record<string, unknown>)[key] === true;
}

/** 统一提取错误文案（优先服务端 message，其次 Error.message，最后 fallback） */
export function getApiErrorMessage(error: unknown, fallback = "操作失败"): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) {
    if (error.name === "AbortError") return "请求超时，请稍后重试";
    if (error instanceof TypeError) return "网络异常，请检查网络后重试";
    return error.message || fallback;
  }
  return fallback;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  params?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
  /** 请求超时，默认 30 秒；批量导入等长任务可单独放宽 */
  timeoutMs?: number;
  /** 调用方取消信号（组件卸载/切换筛选时使用） */
  signal?: AbortSignal;
}

/** 管理端会话失效事件：AdminShell 监听后统一跳转登录页 */
export const ADMIN_SESSION_EXPIRED_EVENT = "admin:session-expired";

function buildUrl(path: string, params?: Record<string, string | number | undefined>): string {
  const url = path.startsWith("/") ? path : `/${path}`;
  if (!params) return url;

  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      searchParams.set(key, String(value));
    }
  });

  const query = searchParams.toString();
  return query ? `${url}?${query}` : url;
}

const CSRF_HEADER_NAME = "X-CSRF-Token";
const CSRF_COOKIE_NAME = "__Host-csrf_token";

function getCSRFTokenFromCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${CSRF_COOKIE_NAME}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

let csrfRefreshPromise: Promise<string | null> | null = null;

async function refreshCSRFToken(): Promise<string | null> {
  try {
    const response = await fetch("/api/auth/csrf", {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    // /api/auth/csrf 通过 Set-Cookie 下发 token，JSON body 不返回 token。
    // 必须重新读 Cookie，否则这里返回 null，首个写请求会缺少 X-CSRF-Token。
    const token = getCSRFTokenFromCookie();
    return token;
  } catch {
    return null;
  }
}

async function getCSRFToken(): Promise<string | null> {
  const existing = getCSRFTokenFromCookie();
  if (existing) return existing;

  if (!csrfRefreshPromise) {
    csrfRefreshPromise = refreshCSRFToken().finally(() => {
      csrfRefreshPromise = null;
    });
  }
  return csrfRefreshPromise;
}

/**
 * 发送 API 请求
 */
export async function apiRequest<T = unknown>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { method = "GET", body, params, headers: customHeaders, timeoutMs = 30000 } = options;
  const url = buildUrl(path, params);

  const send = async (isRetry = false): Promise<T> => {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...customHeaders,
    };

    const init: RequestInit = {
      method,
      headers,
      credentials: "include", // 自动带上 Cookie
    };

    if (body !== undefined) {
      if (body instanceof FormData) {
        init.body = body;
      } else {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
    }

    // 非安全方法自动附加 CSRF Token
    const CSRF_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
    const needsCSRF = !CSRF_SAFE_METHODS.has(method);
    if (needsCSRF) {
      const csrfToken = await getCSRFToken();
      if (csrfToken) {
        headers[CSRF_HEADER_NAME] = csrfToken;
      } else {
        console.warn("[apiClient] CSRF token 不可用，请求可能被服务器拒绝");
      }
    }

    // 请求超时保护（默认 30 秒）+ 调用方取消信号
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let clientAborted = false;
    const onAbort = () => {
      clientAborted = true;
      controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        clientAborted = true;
        controller.abort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    init.signal = controller.signal;

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (options.signal?.aborted || clientAborted) {
        throw new ApiError("REQUEST_ABORTED", "请求已取消", 0);
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new ApiError("TIMEOUT", "请求超时，请稍后重试", 408);
      }
      if (error instanceof TypeError) {
        throw new ApiError("NETWORK_ERROR", "网络异常，请检查网络后重试", 0);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener("abort", onAbort);
    }

    // 尝试解析 JSON，即使状态码不是 2xx
    let data: ApiResponse<T> = { success: true };
    if (response.status !== 204) {
      try {
        data = (await response.json()) as ApiResponse<T>;
      } catch {
        throw new ApiError("PARSE_ERROR", "响应解析失败", response.status);
      }
    }

    if (!response.ok || !data.success) {
      // 管理端会话失效：统一广播，由 AdminShell 跳转登录页，避免各页面重复处理。
      if (
        response.status === 401 &&
        path.startsWith("/api/admin/") &&
        !path.startsWith("/api/admin/login") &&
        typeof window !== "undefined"
      ) {
        window.dispatchEvent(new Event(ADMIN_SESSION_EXPIRED_EVENT));
      }
      // CSRF 校验失败时刷新 Token 并重试一次
      if (!isRetry && response.status === 403 && data.error?.code === "CSRF_INVALID") {
        await refreshCSRFToken();
        return send(true);
      }

      throw new ApiError(
        data.error?.code || "UNKNOWN_ERROR",
        data.error?.message || `请求失败 (${response.status})`,
        response.status,
        data.error?.details,
        data.data
      );
    }

    return data.data as T;
  };

  return send();
}

/**
 * 便捷方法：GET 请求
 */
export function apiGet<T = unknown>(
  path: string,
  params?: Record<string, string | number | undefined>,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<T> {
  return apiRequest<T>(path, { method: "GET", params, ...options });
}

/**
 * 便捷方法：POST 请求
 */
export function apiPost<T = unknown>(
  path: string,
  body?: unknown,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<T> {
  return apiRequest<T>(path, { method: "POST", body, ...options });
}

/**
 * 便捷方法：PATCH 请求
 */
export function apiPatch<T = unknown>(path: string, body?: unknown): Promise<T> {
  return apiRequest<T>(path, { method: "PATCH", body });
}

/**
 * 便捷方法：PUT 请求
 */
export function apiPut<T = unknown>(path: string, body?: unknown): Promise<T> {
  return apiRequest<T>(path, { method: "PUT", body });
}

/**
 * 便捷方法：DELETE 请求
 */
export function apiDelete<T = unknown>(path: string, body?: unknown): Promise<T> {
  return apiRequest<T>(path, { method: "DELETE", body });
}
