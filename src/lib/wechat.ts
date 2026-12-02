/**
 * 微信 JS-SDK 集成
 * 用于在微信内置浏览器中实现自定义分享
 */

import crypto from "crypto";
import {
  deleteSharedCacheEntry,
  getOrRefreshSharedToken,
  type SharedTokenEntry,
} from "@/lib/shared-cache";

/** WeChat API 请求超时（毫秒） */
const WECHAT_API_TIMEOUT_MS = 10_000;

/** 内存微缓存 TTL：以数据库共享缓存为准，内存仅用于削减单实例的 DB 读取频率 */
const MEMORY_CACHE_TTL_MS = 30_000;

/** 带超时的 WeChat API fetch（appSecret 在 query string 中是微信 API 设计要求；init 可传 POST 等） */
async function wechatFetch(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WECHAT_API_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

function validateExpiresIn(expiresIn: unknown, context: string): number {
  const n = Number(expiresIn);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`[WeChat] ${context}: expires_in 无效 (${expiresIn})，无法缓存`);
  }
  return n;
}

// ============================================
// 类型定义
// ============================================

/** 微信配置签名 */
export interface WechatSignature {
  appId: string;
  timestamp: number;
  nonceStr: string;
  signature: string;
}

/** 缓存的 Access Token（内存微缓存，共享事实源为 SharedCacheEntry 表） */
interface CachedToken {
  accessToken: string;
  expiresAt: number;
  /** 内存写入时间：超过 MEMORY_CACHE_TTL_MS 后重新读共享缓存 */
  cachedAt: number;
}

/** 缓存的 JSApi Ticket */
interface CachedTicket {
  ticket: string;
  expiresAt: number;
  cachedAt: number;
}

function readMemoryCache(
  entry: { expiresAt: number; cachedAt: number } | null | undefined
): boolean {
  const now = Date.now();
  return Boolean(entry && entry.expiresAt > now && now - entry.cachedAt < MEMORY_CACHE_TTL_MS);
}

// ============================================
// 缓存：SharedCacheEntry 表为多实例共享事实源，以下为进程内 30 秒微缓存
// ============================================

let cachedAccessToken: CachedToken | null = null;
let cachedJsApiTicket: CachedTicket | null = null;
let accessTokenPromise: Promise<string> | null = null;
let jsApiTicketPromise: Promise<string> | null = null;

// ============================================
// 微信 API 调用
// ============================================

/**
 * 获取 Access Token
 * 有效期 7200 秒；共享缓存（SharedCacheEntry 表）为事实源，多实例经 advisory lock 互斥刷新，
 * 内存仅作 30 秒微缓存削减 DB 读取；Promise 锁防止单实例并发刷新导致频率超限。
 * DB 不可用时回退为进程内直接获取，保证单实例/开发环境可用。
 */
export async function getWechatAccessToken(): Promise<string> {
  const appId = process.env.WECHAT_APP_ID;
  const appSecret = process.env.WECHAT_APP_SECRET;

  if (!appId || !appSecret) {
    throw new Error("微信 AppID 或 AppSecret 未配置");
  }

  if (readMemoryCache(cachedAccessToken)) {
    return cachedAccessToken!.accessToken;
  }

  // 如果已有请求在获取中，复用该 Promise
  if (accessTokenPromise) {
    return accessTokenPromise;
  }

  accessTokenPromise = (async () => {
    try {
      const entry = await getOrRefreshSharedToken({
        key: `wechat:access_token:${appId}`,
        refresh: async (): Promise<SharedTokenEntry> => {
          const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${appId}&secret=${appSecret}`;

          const response = await wechatFetch(url);
          if (!response.ok) {
            throw new Error(`Access Token 请求失败: HTTP ${response.status}`);
          }
          const data = await response.json();

          if (data.errcode) {
            throw new Error(`获取 Access Token 失败: ${data.errmsg}`);
          }

          const expiresIn = validateExpiresIn(data.expires_in, "access_token");
          return {
            value: data.access_token,
            expiresAt: Date.now() + (expiresIn - 300) * 1000,
          };
        },
      });
      cachedAccessToken = {
        accessToken: entry.value,
        expiresAt: entry.expiresAt,
        cachedAt: Date.now(),
      };
      return entry.value;
    } finally {
      accessTokenPromise = null;
    }
  })();

  return accessTokenPromise;
}

/** 使公众号 access_token 失效（内存 + 共享缓存）：微信返回 40001/42001 时由发送方 await 后重试 */
export async function invalidateWechatAccessToken(): Promise<void> {
  cachedAccessToken = null;
  const appId = process.env.WECHAT_APP_ID;
  if (appId) await deleteSharedCacheEntry(`wechat:access_token:${appId}`);
}

/**
 * 获取 JSApi Ticket
 * 有效期 7200 秒，需要缓存
 * 使用 Promise 锁防止并发刷新
 */
async function getJsApiTicket(): Promise<string> {
  if (readMemoryCache(cachedJsApiTicket)) {
    return cachedJsApiTicket!.ticket;
  }

  // 如果已有请求在获取中，复用该 Promise
  if (jsApiTicketPromise) {
    return jsApiTicketPromise;
  }

  jsApiTicketPromise = (async () => {
    try {
      const appId = process.env.WECHAT_APP_ID;
      const entry = await getOrRefreshSharedToken({
        key: `wechat:jsapi_ticket:${appId}`,
        refresh: async (): Promise<SharedTokenEntry> => {
          // 先获取 Access Token
          const accessToken = await getWechatAccessToken();

          const url = `https://api.weixin.qq.com/cgi-bin/ticket/getticket?access_token=${accessToken}&type=jsapi`;

          const response = await wechatFetch(url);
          if (!response.ok) {
            throw new Error(`JSApi Ticket 请求失败: HTTP ${response.status}`);
          }
          const data = await response.json();

          if (data.errcode !== 0) {
            throw new Error(`获取 JSApi Ticket 失败: ${data.errmsg}`);
          }

          const expiresIn = validateExpiresIn(data.expires_in, "jsapi_ticket");
          return {
            value: data.ticket,
            expiresAt: Date.now() + (expiresIn - 300) * 1000,
          };
        },
      });
      cachedJsApiTicket = {
        ticket: entry.value,
        expiresAt: entry.expiresAt,
        cachedAt: Date.now(),
      };
      return entry.value;
    } finally {
      jsApiTicketPromise = null;
    }
  })();

  return jsApiTicketPromise;
}

// ============================================
// 签名生成
// ============================================

/**
 * 生成随机字符串
 */
function generateNonceStr(): string {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * 生成签名
 */
function generateSign(ticket: string, nonceStr: string, timestamp: number, url: string): string {
  // 按字典序排列参数
  const str = `jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${url}`;

  // SHA1 签名
  return crypto.createHash("sha1").update(str).digest("hex");
}

/**
 * 获取微信 JS-SDK 配置签名
 * @param url 当前页面 URL (不含 hash)
 */
export async function getWechatSignature(url: string): Promise<WechatSignature> {
  const appId = process.env.WECHAT_APP_ID;

  if (!appId) {
    throw new Error("微信 AppID 未配置");
  }

  // 获取 JSApi Ticket
  const ticket = await getJsApiTicket();

  // 生成签名参数
  const nonceStr = generateNonceStr();
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = generateSign(ticket, nonceStr, timestamp, url);

  return {
    appId,
    timestamp,
    nonceStr,
    signature,
  };
}

// ============================================
// 工具函数
// ============================================

/**
 * 检测是否在微信浏览器中
 */
export function isWechatBrowser(): boolean {
  if (typeof window === "undefined") return false;

  const ua = window.navigator.userAgent.toLowerCase();
  return ua.includes("micromessenger");
}

// ============================================
// 微信开放平台网页授权登录
// ============================================

/** 微信用户信息 */
export interface WechatUserInfo {
  openid: string;
  unionid?: string;
  nickname: string;
  sex: number;
  province: string;
  city: string;
  country: string;
  headimgurl: string;
  privilege: string[];
}

/**
 * 生成微信网页授权 URL
 * 用于 PC 端扫码登录
 */
export function getWechatOAuthUrl(redirectUri: string, state?: string): string {
  const appId = process.env.WECHAT_OPEN_APP_ID || process.env.WECHAT_APP_ID;

  if (!appId) {
    throw new Error("微信 AppID 未配置");
  }

  const encodedRedirect = encodeURIComponent(redirectUri);
  const oauthState = state || crypto.randomBytes(8).toString("hex");

  // 微信开放平台网页授权 URL
  return `https://open.weixin.qq.com/connect/qrconnect?appid=${appId}&redirect_uri=${encodedRedirect}&response_type=code&scope=snsapi_login&state=${oauthState}#wechat_redirect`;
}

/**
 * 生成微信服务号网页授权 URL
 * 用于微信内 H5 授权登录
 */
export function getWechatMpOAuthUrl(
  redirectUri: string,
  state?: string,
  scope: "snsapi_base" | "snsapi_userinfo" = "snsapi_userinfo"
): string {
  const appId = process.env.WECHAT_MP_APP_ID || process.env.WECHAT_APP_ID;

  if (!appId) {
    throw new Error("微信服务号 AppID 未配置");
  }

  const encodedRedirect = encodeURIComponent(redirectUri);
  const oauthState = state || crypto.randomBytes(8).toString("hex");

  return `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${appId}&redirect_uri=${encodedRedirect}&response_type=code&scope=${scope}&state=${oauthState}#wechat_redirect`;
}

/**
 * 通过 code 获取 Access Token 和 OpenID
 * @param code 微信回调的 code
 * @param type 登录类型: open(开放平台) | mp(服务号)
 */
export async function getWechatOAuthToken(
  code: string,
  type: "open" | "mp" = "open"
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  openid: string;
  unionid?: string;
  scope: string;
}> {
  let appId: string | undefined;
  let appSecret: string | undefined;

  if (type === "open") {
    appId = process.env.WECHAT_OPEN_APP_ID || process.env.WECHAT_APP_ID;
    appSecret = process.env.WECHAT_OPEN_APP_SECRET || process.env.WECHAT_APP_SECRET;
  } else {
    appId = process.env.WECHAT_MP_APP_ID || process.env.WECHAT_APP_ID;
    appSecret = process.env.WECHAT_MP_APP_SECRET || process.env.WECHAT_APP_SECRET;
  }

  if (!appId || !appSecret) {
    throw new Error("微信 AppID 或 AppSecret 未配置");
  }

  const url = `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${appId}&secret=${appSecret}&code=${code}&grant_type=authorization_code`;

  const response = await wechatFetch(url);
  if (!response.ok) {
    throw new Error(`微信 OAuth Token 请求失败: HTTP ${response.status}`);
  }
  const data = await response.json();

  if (data.errcode) {
    throw new Error(`获取微信 Access Token 失败: ${data.errmsg}`);
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
    openid: data.openid,
    unionid: data.unionid,
    scope: data.scope,
  };
}

/**
 * 通过 Access Token 获取微信用户信息
 */
export async function getWechatUserInfo(
  accessToken: string,
  openid: string
): Promise<WechatUserInfo> {
  const url = `https://api.weixin.qq.com/sns/userinfo?access_token=${accessToken}&openid=${openid}&lang=zh_CN`;

  const response = await wechatFetch(url);
  if (!response.ok) {
    throw new Error(`微信用户信息请求失败: HTTP ${response.status}`);
  }
  const data = await response.json();

  if (data.errcode) {
    throw new Error(`获取微信用户信息失败: ${data.errmsg}`);
  }

  return data as WechatUserInfo;
}

// ============================================
// 微信小程序登录（wx.login code 换 session）
// ============================================

/** 小程序 code2session 结果 */
export interface WechatSessionInfo {
  openid: string;
  unionid?: string;
  sessionKey: string;
}

/** 小程序凭证（多小程序场景由 lib/miniprogram-clients.ts 按 clientId 解析后传入） */
export interface MiniprogramCredentials {
  appId: string;
  appSecret: string;
}

/**
 * 旧版单小程序凭证：WECHAT_MINIPROGRAM_APP_ID/SECRET，回退 WECHAT_APP_ID/SECRET。
 * 未显式传入凭证时使用（存量调用方零改动）。
 */
export function legacyMiniprogramCredentials(): MiniprogramCredentials | null {
  const appId = process.env.WECHAT_MINIPROGRAM_APP_ID || process.env.WECHAT_APP_ID;
  const appSecret = process.env.WECHAT_MINIPROGRAM_APP_SECRET || process.env.WECHAT_APP_SECRET;
  if (!appId || !appSecret) return null;
  return { appId, appSecret };
}

/**
 * 小程序 wx.login code 换取 openid / unionid / session_key
 *
 * 安全约束：
 * - session_key 仅随返回值传递，调用方不得落库/下发前端/写入日志
 *   （本项目不解密手机号，绑定统一走 SMS 验证码）
 * - 凭证默认取旧版单小程序变量（WECHAT_MINIPROGRAM_* → WECHAT_* 回退）；
 *   多小程序部署由调用方传入 credentials
 */
export async function code2session(
  code: string,
  credentials?: MiniprogramCredentials
): Promise<WechatSessionInfo> {
  const cred = credentials ?? legacyMiniprogramCredentials();
  if (!cred) {
    throw new Error("微信小程序 AppID 或 AppSecret 未配置");
  }
  const { appId, appSecret } = cred;

  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${appId}&secret=${appSecret}&js_code=${code}&grant_type=authorization_code`;

  const response = await wechatFetch(url);
  if (!response.ok) {
    throw new Error(`微信 code2session 请求失败: HTTP ${response.status}`);
  }
  const data = await response.json();

  if (data.errcode) {
    throw new Error(`微信 code2session 失败: ${data.errmsg}`);
  }

  if (!data.openid || !data.session_key) {
    throw new Error("微信 code2session 返回数据不完整");
  }

  return {
    openid: data.openid,
    unionid: data.unionid,
    sessionKey: data.session_key,
  };
}

// ============================================
// 小程序手机号快速验证（phoneCode 换真实手机号）
// ============================================

/** 小程序专用 access_token 缓存（按 appId 隔离，多小程序并存时互不覆盖） */
const mpAccessTokenCache = new Map<string, CachedToken>();
const mpAccessTokenPromises = new Map<string, Promise<string>>();

/**
 * 获取小程序 access_token（7200 秒，按 appId 缓存 + Promise 锁，与 getWechatAccessToken 同策略）
 * 凭证默认取旧版单小程序变量；多小程序部署由调用方传入 credentials
 */
async function getMiniprogramAccessToken(credentials?: MiniprogramCredentials): Promise<string> {
  const cred = credentials ?? legacyMiniprogramCredentials();
  if (!cred) {
    throw new Error("微信小程序 AppID 或 AppSecret 未配置");
  }
  const { appId, appSecret } = cred;

  const cached = mpAccessTokenCache.get(appId);
  if (readMemoryCache(cached)) {
    return cached!.accessToken;
  }
  const inflight = mpAccessTokenPromises.get(appId);
  if (inflight) {
    return inflight;
  }

  const promise = (async () => {
    const entry = await getOrRefreshSharedToken({
      key: `wechat:mp_access_token:${appId}`,
      refresh: async (): Promise<SharedTokenEntry> => {
        const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${appId}&secret=${appSecret}`;
        const response = await wechatFetch(url);
        if (!response.ok) {
          throw new Error(`小程序 Access Token 请求失败: HTTP ${response.status}`);
        }
        const data = await response.json();
        if (data.errcode) {
          throw new Error(`获取小程序 Access Token 失败: ${data.errmsg}`);
        }
        const expiresIn = validateExpiresIn(data.expires_in, "miniprogram_access_token");
        return {
          value: data.access_token,
          expiresAt: Date.now() + (expiresIn - 300) * 1000,
        };
      },
    });
    mpAccessTokenCache.set(appId, {
      accessToken: entry.value,
      expiresAt: entry.expiresAt,
      cachedAt: Date.now(),
    });
    return entry.value;
  })();

  mpAccessTokenPromises.set(appId, promise);
  try {
    return await promise;
  } finally {
    mpAccessTokenPromises.delete(appId);
  }
}

/** 使指定小程序的 access_token 失效（内存 + 共享缓存），供 40001/42001 自愈重试 */
async function invalidateMiniprogramAccessToken(appId: string): Promise<void> {
  mpAccessTokenCache.delete(appId);
  await deleteSharedCacheEntry(`wechat:mp_access_token:${appId}`);
}

/**
 * 小程序手机号快速验证组件：phoneCode 换真实手机号
 *
 * 调用微信新版服务端接口 /wxa/business/getuserphonenumber（POST JSON body {code}），
 * 取代已废弃的 session_key 解密方式；每次调用计费，仅用于用户主动授权场景。
 *
 * @param phoneCode - <button open-type="getPhoneNumber"> 回调中的 detail.code
 * @param credentials - 多小程序凭证（缺省走旧版单小程序变量）
 * @returns 脱敏前纯数字手机号（purePhoneNumber）
 */
export async function getMiniprogramPhone(
  phoneCode: string,
  credentials?: MiniprogramCredentials
): Promise<string> {
  const accessToken = await getMiniprogramAccessToken(credentials);
  const url = `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${accessToken}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WECHAT_API_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: phoneCode }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new Error(`微信手机号接口请求失败: HTTP ${response.status}`);
  }
  const data = await response.json();

  if (data.errcode) {
    throw new Error(`微信手机号换取失败: ${data.errmsg} (errcode=${data.errcode})`);
  }

  const phone = data.phone_info?.purePhoneNumber || data.phone_info?.phoneNumber;
  if (!phone) {
    throw new Error("微信手机号接口返回数据缺少 phone_info");
  }
  return String(phone);
}

// ============================================
// 小程序订阅消息（一次订阅一次推送）
// ============================================

/**
 * 发送小程序订阅消息。
 *
 * 前置条件：
 * - 模板已在微信公众平台创建，data 的键（thing1/phrase2/time3 等）与模板字段一一对应；
 * - 用户已通过 wx.requestSubscribeMessage 授权该模板（未订阅时微信返回 43101，
 *   调用方按 fail-soft 处理，不视为异常）。
 *
 * 凭证默认取旧版单小程序变量；多小程序部署由调用方传入 credentials。
 */
export async function sendMiniprogramSubscribeMessage(params: {
  openid: string;
  templateId: string;
  /** 点击消息卡片跳转的小程序页面路径（如 pages/records/records） */
  page?: string;
  /** 模板数据：键为模板字段名，值为 { value } */
  data: Record<string, { value: string }>;
  credentials?: MiniprogramCredentials;
}): Promise<{ ok: boolean; errcode?: number; errmsg?: string }> {
  const cred = params.credentials ?? legacyMiniprogramCredentials();

  const post = async (): Promise<{ ok: boolean; errcode?: number; errmsg?: string }> => {
    const accessToken = await getMiniprogramAccessToken(params.credentials);
    const url = `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${accessToken}`;

    const response = await wechatFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        touser: params.openid,
        template_id: params.templateId,
        ...(params.page ? { page: params.page } : {}),
        data: params.data,
      }),
    });

    if (!response.ok) {
      throw new Error(`小程序订阅消息请求失败: HTTP ${response.status}`);
    }

    const data = (await response.json()) as { errcode?: number; errmsg?: string };
    const errcode = data.errcode ?? 0;
    return { ok: errcode === 0, errcode, errmsg: data.errmsg };
  };

  const first = await post();
  // 40001/42001 = token 被微信侧作废（多实例刷新/主动失效）：
  // 清内存与共享缓存后重取 token 并重试一次，避免持续使用已失效的 token
  if ((first.errcode === 40001 || first.errcode === 42001) && cred) {
    await invalidateMiniprogramAccessToken(cred.appId);
    return post();
  }
  return first;
}
