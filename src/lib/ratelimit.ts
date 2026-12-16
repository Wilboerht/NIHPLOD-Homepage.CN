/**
 * 速率限制工具
 * 使用内存 LRU 缓存实现简单的 IP 限流
 */
import { LRUCache } from "lru-cache";
import {
  rateLimitDB,
  cleanupRateLimitRecords,
  clearRateLimitDB,
  clearFallbackRateLimit,
} from "./ratelimit-db";
export { getClientIP } from "./client-ip";
import { normalizeRateLimitIdentifier } from "./client-ip";

/** 速率限制配置 */
export interface RateLimitOptions {
  /** 最大请求数 */
  maxRequests: number;
  /** 时间窗口（毫秒） */
  windowMs: number;
  /**
   * 数据库存储故障时的行为：
   * - memory：降级为单实例内存（仅适合低风险端点）
   * - fail_closed：直接拒绝（安全敏感端点，防止多实例限流被绕过）
   */
  storageFailureMode?: "memory" | "fail_closed";
  /**
   * 显式选择存储：读轮询端点可用 memory 降低 RateLimitRecord 写放大；
   * 写操作仍应使用 database（默认）。
   */
  storage?: "database" | "memory";
}

/** 安全敏感端点：DB 限流故障时 fail-closed，不能静默退化为单实例内存。 */
const FAIL_CLOSED_RATE_LIMIT_TYPES = new Set<string>([
  "login",
  "admin-login",
  "admin-totp",
  "refresh",
  "reset-password",
  "oauth-token",
  "oauth-authorize",
  "oauth-introspect",
  "oauth-revoke",
  "wechat-callback",
  "douyin-callback",
  "wechat-bind",
  "miniprogram-login",
  "sms-daily-phone",
  "sms-daily-ip",
  "account-deletion",
  "account-deletion-code",
  "account-deletion-cancel",
  "agent-auth",
]);

/** 速率限制结果 */
export interface RateLimitResult {
  /** 是否允许请求 */
  success: boolean;
  /** 剩余请求次数 */
  remaining: number;
  /** 重置时间戳 */
  reset: number;
  /** 限制总次数 */
  limit: number;
}

/** 请求记录 */
interface RequestRecord {
  timestamps: number[];
  windowStart: number;
}

/** 内存缓存 - 使用 LRU 防止无界增长 */
const rateLimitCache = new LRUCache<string, RequestRecord>({
  max: 5000,
  ttl: 60 * 60 * 1000, // 1 小时
});

/** 每个 key 的互斥锁，防止 TOCTOU 竞态 */
const mutexMap = new Map<string, Promise<void>>();

let _rateLimitStorageValidated = false;

function checkProductionRateLimitStorage(): void {
  // 只有校验通过才缓存：配置错误时每次调用都必须抛错（fail-closed）。
  // 旧实现在校验前设置标志，首次抛错后后续调用会跳过检查、静默回落到
  // 单实例内存限流，多实例配额保护形同虚设。
  if (_rateLimitStorageValidated) return;
  if (
    process.env.NODE_ENV === "production" &&
    process.env.RATE_LIMIT_STORAGE !== "database" &&
    process.env.RATE_LIMIT_STORAGE !== "memory"
  ) {
    throw new Error(
      "[RateLimit] 生产环境必须设置 RATE_LIMIT_STORAGE=database，" +
        "多实例部署时内存限流各实例不共享，存在被绕过风险。" +
        "若仅单实例部署，请设置 RATE_LIMIT_STORAGE=memory 以显式允许。"
    );
  }
  _rateLimitStorageValidated = true;
}

async function withMutex<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const start = Date.now();
  const timeoutMs = 5000;
  while (mutexMap.has(key)) {
    if (Date.now() - start > timeoutMs) {
      mutexMap.delete(key); // 超时后强制释放过期的互斥锁
      break;
    }
    await mutexMap.get(key);
  }
  let resolve: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  mutexMap.set(key, promise);
  try {
    return await fn();
  } finally {
    mutexMap.delete(key);
    resolve!();
  }
}

/** 默认配置 */
const DEFAULT_OPTIONS: RateLimitOptions = {
  maxRequests: 100,
  windowMs: 60 * 1000, // 1 分钟
};

/** 读取限流环境变量（正整数，非法值回退默认），便于按部署规模调整 OAuth 配额 */
function envRateLimit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** 预定义的限制配置 */
export const RATE_LIMIT_PRESETS = {
  /** 默认 API 限制 */
  default: { maxRequests: 100, windowMs: 60 * 1000 },
  /** 面部分析限制 - 严格 */
  "face-analyze": { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  /** 综合分析限制 - 严格，与面部分析一致 */
  "comprehensive-analyze": { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  /** 表单提交限制 */
  form: { maxRequests: 10, windowMs: 60 * 1000 },
  /** PoW 人机验证挑战签发 - 每分钟 20 次（每次提交消耗一个挑战） */
  captcha: { maxRequests: 20, windowMs: 60 * 1000 },
  /** 短信发送每日上限 - 手机号级（配合每小时 5 次，堵住"每小时 5 条 × 24h = 120 条/天"的轰炸窗口） */
  "sms-daily-phone": { maxRequests: 20, windowMs: 24 * 60 * 60 * 1000 },
  /** 短信发送每日上限 - IP 级（防分布式低成本轮换号码发短信烧费用） */
  "sms-daily-ip": { maxRequests: 100, windowMs: 24 * 60 * 60 * 1000 },
  /** 登录限制 - 防暴力破解 */
  login: { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  /** AI Chat 限制 - 每分钟 10 次 */
  chat: { maxRequests: 10, windowMs: 60 * 1000 },
  /** 用户级 Chat 限制 - 每分钟 15 次 */
  "chat-user": { maxRequests: 15, windowMs: 60 * 1000 },
  /** OSS 签名获取限制 - 每分钟 20 次 */
  "oss-sign": { maxRequests: 20, windowMs: 60 * 1000 },
  /** Token 刷新限制 - 每 5 分钟 10 次 */
  refresh: { maxRequests: 10, windowMs: 5 * 60 * 1000 },
  /** 密码重置限制 - 每 15 分钟 5 次 */
  "reset-password": { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  /** 换绑手机号限制 - 每 15 分钟 5 次（用户级，防枚举/防滥用） */
  "phone-rebind": { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  /** 昵称修改限制 - 每小时 10 次（用户级，防高频试探风控词表） */
  "nickname-change": { maxRequests: 10, windowMs: 60 * 60 * 1000 },
  /** OAuth 注销二次验证码 - 每小时 5 次（用户级） */
  "account-deletion-code": { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  /** 账号注销申请 - 每天 3 次（用户级，防恶意注销/滥用） */
  "account-deletion": { maxRequests: 3, windowMs: 24 * 60 * 60 * 1000 },
  /** 账号注销撤回 - 每天 5 次（用户级，独立桶，不消耗申请额度） */
  "account-deletion-cancel": { maxRequests: 5, windowMs: 24 * 60 * 60 * 1000 },
  /** 管理员登录限制 - 每 15 分钟 5 次（独立桶，不与 C 端 login 共享） */
  "admin-login": { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  /** 管理员 TOTP 二次验证限制 - 每 5 分钟 3 次 */
  "admin-totp": { maxRequests: 3, windowMs: 5 * 60 * 1000 },
  /** OAuth 授权端点 - 每分钟 30 次（OAUTH_AUTHORIZE_RATE_LIMIT 可覆盖） */
  "oauth-authorize": {
    maxRequests: envRateLimit("OAUTH_AUTHORIZE_RATE_LIMIT", 30),
    windowMs: 60 * 1000,
  },
  /**
   * OAuth Token 端点 - 默认每分钟 600 次（OAUTH_TOKEN_RATE_LIMIT 可覆盖）。
   * 该预设同时用于 IP 桶与 client 桶：子站 BFF/服务端通常共享出口 IP，
   * 60 次/分钟会在用户量上来后误伤合法流量。认证成功后另有 client 桶塑形。
   */
  "oauth-token": {
    maxRequests: envRateLimit("OAUTH_TOKEN_RATE_LIMIT", 600),
    windowMs: 60 * 1000,
  },
  /** OAuth UserInfo 资源端点 - 默认 600 次/分钟（OAUTH_USERINFO_RATE_LIMIT 可覆盖） */
  "oauth-userinfo": {
    maxRequests: envRateLimit("OAUTH_USERINFO_RATE_LIMIT", 600),
    windowMs: 60 * 1000,
  },
  /** OAuth Introspection 端点 - 默认 1200 次/分钟（OAUTH_INTROSPECT_RATE_LIMIT 可覆盖） */
  "oauth-introspect": {
    maxRequests: envRateLimit("OAUTH_INTROSPECT_RATE_LIMIT", 1200),
    windowMs: 60 * 1000,
  },
  /** OAuth JWKS 端点 - 每分钟 60 次（公钥端点不宜过高） */
  "oauth-jwks": { maxRequests: 60, windowMs: 60 * 1000 },
  /** OAuth Token Revocation 端点 - 默认 300 次/分钟（OAUTH_REVOKE_RATE_LIMIT 可覆盖） */
  "oauth-revoke": {
    maxRequests: envRateLimit("OAUTH_REVOKE_RATE_LIMIT", 300),
    windowMs: 60 * 1000,
  },
  /** 微信 OAuth 回调 - 每分钟 30 次 */
  "wechat-callback": { maxRequests: 30, windowMs: 60 * 1000 },
  /** 抖音 OAuth 回调 - 每分钟 30 次（与 wechat-callback 口径一致） */
  "douyin-callback": { maxRequests: 30, windowMs: 60 * 1000 },
  /** 微信绑定 - 每分钟 5 次 */
  "wechat-bind": { maxRequests: 20, windowMs: 60 * 1000 },
  /** 微信小程序登录（全小程序共用）- 每分钟 5 次（与 wechat-bind 口径一致，防 code 爆破） */
  "miniprogram-login": { maxRequests: 30, windowMs: 60 * 1000 },
  /** 健康检查 - 每分钟 10 次 */
  health: { maxRequests: 10, windowMs: 60 * 1000 },
  /** OIDC Discovery 端点 - 每分钟 30 次（公开可缓存端点） */
  "oauth-discovery": { maxRequests: 30, windowMs: 60 * 1000 },
  /** Agent ID-JAG 注册 - 每小时 60 次（按 IP 限流） */
  "agent-auth": { maxRequests: 60, windowMs: 60 * 60 * 1000 },
  /** OAuth post_logout_redirect_uri 校验 - 每分钟 20 次 */
  "oauth-check-post-logout-uri": { maxRequests: 20, windowMs: 60 * 1000 },
  /** VIP 会员读取 - 每分钟 30 次 */
  "vip:read": { maxRequests: 30, windowMs: 60 * 1000 },
  /** VIP 会员写入 - 每分钟 5 次 */
  "vip:write": { maxRequests: 5, windowMs: 60 * 1000 },
} as const;

/**
 * 速率限制检查
 *
 * 多租户预留：限流 key 格式可为 {tenantId}:{type}:{identifier}，确保租户间限流隔离。
 * 当前 tenantId 为空字符串，所有租户共享同一限流池。
 *
 * @param identifier - 唯一标识符（通常是 IP 地址）
 * @param type - 限制类型（使用预设配置）
 * @param options - 自定义配置（覆盖预设）
 * @returns 限制检查结果
 */
export async function rateLimit(
  identifier: string,
  type: keyof typeof RATE_LIMIT_PRESETS = "default",
  options?: Partial<RateLimitOptions>
): Promise<RateLimitResult> {
  checkProductionRateLimitStorage();
  // 合并配置
  const preset = RATE_LIMIT_PRESETS[type] || DEFAULT_OPTIONS;
  const opts: RateLimitOptions = { ...preset, ...options };

  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);

  // 数据库模式：支持多实例部署
  if (opts.storage !== "memory" && process.env.RATE_LIMIT_STORAGE === "database") {
    return rateLimitDB(`${type}:${normalizedIdentifier}`, {
      ...opts,
      storageFailureMode:
        opts.storageFailureMode ??
        (FAIL_CLOSED_RATE_LIMIT_TYPES.has(type) ? "fail_closed" : "memory"),
    });
  }

  const now = Date.now();
  const cacheKey = `${type}:${normalizedIdentifier}`;

  return withMutex(cacheKey, () => {
    // 获取或创建请求记录
    let record = rateLimitCache.get(cacheKey);

    if (!record) {
      record = {
        timestamps: [],
        windowStart: now,
      };
      rateLimitCache.set(cacheKey, record);
    }

    // 清理过期的请求记录
    const windowStart = now - opts.windowMs;
    record.timestamps = record.timestamps.filter((t) => t > windowStart);
    record.windowStart = now;

    // 检查是否超过限制
    const currentCount = record.timestamps.length;
    const remaining = Math.max(0, opts.maxRequests - currentCount);
    const reset = now + opts.windowMs;

    if (currentCount >= opts.maxRequests) {
      return {
        success: false,
        remaining: 0,
        reset,
        limit: opts.maxRequests,
      };
    }

    // 记录本次请求
    record.timestamps.push(now);

    return {
      success: true,
      remaining: remaining - 1,
      reset,
      limit: opts.maxRequests,
    };
  });
}

export async function clearRateLimit(
  identifier: string,
  type: keyof typeof RATE_LIMIT_PRESETS = "default"
): Promise<number> {
  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);
  const cacheKey = `${type}:${normalizedIdentifier}`;
  const removedFromMemory = rateLimitCache.delete(cacheKey) ? 1 : 0;
  if (process.env.RATE_LIMIT_STORAGE !== "database") return removedFromMemory;

  clearFallbackRateLimit(cacheKey);
  return clearRateLimitDB(cacheKey);
}

export { cleanupRateLimitRecords };

/** 双重限流结果 */
export interface DualRateLimitResult extends RateLimitResult {
  /** 被限制的类型：ip | user | null（未被限制） */
  limitedBy: "ip" | "user" | null;
}

/**
 * 双重速率限制检查（IP + 用户级）
 *
 * 优先检查 IP 限流，再检查用户级限流
 * 任一触发即拒绝请求
 *
 * @param ip - IP 地址
 * @param userId - 用户 ID（可选，未登录用户只检查 IP）
 * @param ipType - IP 限流类型
 * @param userType - 用户限流类型
 * @returns 限制检查结果
 */
export async function dualRateLimit(
  ip: string,
  userId: string | null | undefined,
  ipType: keyof typeof RATE_LIMIT_PRESETS = "chat",
  userType: keyof typeof RATE_LIMIT_PRESETS = "chat-user"
): Promise<DualRateLimitResult> {
  // 1. 检查 IP 限流
  const ipResult = await rateLimit(ip, ipType);
  if (!ipResult.success) {
    return {
      ...ipResult,
      limitedBy: "ip",
    };
  }

  // 2. 如果有用户 ID，检查用户级限流
  if (userId) {
    const userResult = await rateLimit(`user:${userId}`, userType);
    if (!userResult.success) {
      return {
        ...userResult,
        limitedBy: "user",
      };
    }

    // 返回较严格的限制信息
    return {
      success: true,
      remaining: Math.min(ipResult.remaining, userResult.remaining),
      reset: Math.max(ipResult.reset, userResult.reset),
      limit: Math.min(ipResult.limit, userResult.limit),
      limitedBy: null,
    };
  }

  return {
    ...ipResult,
    limitedBy: null,
  };
}
