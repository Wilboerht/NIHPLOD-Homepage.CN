/**
 * 认证逻辑
 * 服务端认证验证和会话管理
 */
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { verifyToken, verifyUserToken, verifyOAuthAccessToken } from "./jwt";
import { validateCSRFToken, csrfForbiddenResponse } from "./csrf";
import {
  AUTH_COOKIE_NAME,
  USER_COOKIE_NAME,
  type AdminUser,
  type UserInfo,
  type AdminJWTPayload,
  type UserJWTPayload,
} from "@/types/auth";
import { prisma } from "./prisma";
import type { UserStatus, AdminStatus } from "@/generated/prisma/client";
import { isTokenBlacklisted } from "@/lib/token-blacklist";
import { getConsentStatus } from "@/lib/consent-status";
import { userRouteRequiresConsent } from "@/lib/consent-route-policy";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { normalizeRateLimitIdentifier } from "@/lib/client-ip";
import { resolveAdminPermissions } from "@/lib/admin-permissions";

const CSRF_SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const verifiedAdminIds = new WeakMap<NextRequest, string>();

// ============================================
// 管理员认证
// ============================================

/**
 * 检查管理员账号是否有效
 */
export function isAdminActive(status: AdminStatus, deletedAt: Date | null): boolean {
  return status === "ACTIVE" && deletedAt === null;
}

/**
 * 会话版本是否仍然有效。
 * 兼容本次上线前签发的旧 token（无 ver 视为 0）。
 */
export function isAdminSessionCurrent(
  payload: AdminJWTPayload,
  currentVersion: number | null | undefined
): boolean {
  return (payload.ver ?? 0) === (currentVersion ?? 0);
}

/**
 * 从 Cookie 中获取当前登录管理员
 * 用于 Server Components 和 Server Actions
 */
export async function getCurrentAdmin(): Promise<AdminUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;

  if (!token) {
    return null;
  }

  const payload = await verifyToken(token);
  if (!payload) {
    return null;
  }

  // 校验管理员是否已被拉黑（禁用/删除时加入黑名单）
  if (await isTokenBlacklisted(payload.id)) {
    return null;
  }

  // 校验管理员是否仍存在且未被禁用/删除（含权限覆盖与 tokenVersion，供 SSR 页面渲染门禁）
  const admin = await prisma.admin.findUnique({
    where: { id: payload.id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      permissions: true,
      tokenVersion: true,
      status: true,
      deletedAt: true,
    },
  });

  if (!admin || !isAdminActive(admin.status, admin.deletedAt)) {
    return null;
  }

  // 会话版本不匹配 = 已改密/改角色/改权限/被禁用或删除；旧 token 永久失效
  if (!isAdminSessionCurrent(payload, admin.tokenVersion)) {
    return null;
  }

  return {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    role: admin.role,
    permissionOverrides: admin.permissions ?? [],
    permissions: resolveAdminPermissions(admin.role, admin.permissions),
  };
}

/**
 * 获取当前管理员及其主站 JWT 的过期时间（Unix 秒）。
 * 供管理员 SSO 授权端点把子站会话寿命封顶在主站会话剩余寿命内。
 */
export async function getCurrentAdminSession(): Promise<{
  admin: AdminUser;
  exp: number;
} | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  if (!token) return null;

  const payload = await verifyToken(token);
  if (!payload || typeof payload.exp !== "number") return null;

  const admin = await getCurrentAdmin();
  if (!admin) return null;

  return { admin, exp: payload.exp };
}

/**
 * 从请求中获取管理员 Token
 * 支持 Cookie 和 Authorization Header
 */
export function getTokenFromRequest(request: NextRequest): string | null {
  // 优先从 Cookie 获取
  const cookieToken = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (cookieToken) {
    return cookieToken;
  }

  // 回退到 Authorization Header
  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  return null;
}

/**
 * 核心管理员认证（不含 CSRF 校验）
 * 校验顺序：token 签名/过期 → jti 撤销 → 黑名单 → DB 状态 → tokenVersion。
 */
async function verifyAuthCore(request: NextRequest): Promise<AdminJWTPayload | null> {
  const token = getTokenFromRequest(request);
  if (!token) {
    return null;
  }

  const payload = await verifyToken(token);
  if (!payload) {
    return null;
  }

  // 兼容历史：仍检查用户级黑名单（新代码不再写入）
  if (await isTokenBlacklisted(payload.id)) {
    return null;
  }

  // 验证管理员是否仍存在且未被禁用/删除（权限覆盖同步从 DB 实时读取，撤权即时生效）
  const admin = await prisma.admin.findUnique({
    where: { id: payload.id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      permissions: true,
      tokenVersion: true,
      status: true,
      deletedAt: true,
    },
  });

  if (!admin || !isAdminActive(admin.status, admin.deletedAt)) {
    return null;
  }

  if (!isAdminSessionCurrent(payload, admin.tokenVersion)) {
    return null;
  }

  verifiedAdminIds.set(request, admin.id);
  return {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    role: admin.role,
    ver: admin.tokenVersion,
    // jti 必须透传：step-up 凭证按会话绑定/撤销，审计也依赖它区分会话。
    jti: payload.jti,
    permissionOverrides: admin.permissions ?? [],
  };
}

/**
 * 验证请求中的管理员认证信息
 * 用于 API 路由；对非安全方法自动校验 CSRF Token。
 *
 * 注意：该函数将 CSRF 失败与认证失败都折叠为 null，只有需要区分错误码的
 * withAuth/withAdmin 才应使用下面的详细分支。生产请求还会经过 middleware 的
 * CSRF 前置校验，因此缺失 CSRF 不会静默通过。
 */
export async function verifyAuth(request: NextRequest): Promise<AdminJWTPayload | null> {
  const method = request.method?.toUpperCase() ?? "";
  if (!CSRF_SAFE_METHODS.has(method) && !validateCSRFToken(request)) {
    return null;
  }

  return verifyAuthCore(request);
}

/**
 * API 路由保护高阶函数（管理员）
 * 包装 API 处理函数，自动验证 CSRF + 认证，并返回正确的 401/403 语义。
 * 支持 Next.js App Router Route Context
 */
export function withAuth<T extends NextRequest, C = unknown, R extends Response = Response>(
  handler: (request: T, admin: AdminJWTPayload, context: C) => Promise<R>
): (request: T, context: C) => Promise<R> {
  return async (request: T, context: C) => {
    const method = request.method?.toUpperCase() ?? "";

    // CSRF 失败必须是 403，不能与“会话失效”的 401 混淆
    if (!CSRF_SAFE_METHODS.has(method) && !validateCSRFToken(request)) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "CSRF_INVALID", message: "CSRF 验证失败" },
        },
        { status: 403 }
      ) as unknown as R;
    }

    const admin = await verifyAuthCore(request);

    if (!admin) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "UNAUTHORIZED", message: "未授权访问" },
        },
        { status: 401 }
      ) as unknown as R;
    }

    return handler(request, admin, context);
  };
}

/**
 * 基于角色的 API 路由保护高阶函数
 * 在认证基础上增加角色权限校验
 * 支持 Next.js App Router Route Context
 */
export function withRole<T extends NextRequest, C = unknown, R extends Response = Response>(
  allowedRoles: string[],
  handler: (request: T, admin: AdminJWTPayload, context: C) => Promise<R>
): (request: T, context: C) => Promise<R> {
  return withAuth(async (request, admin, context) => {
    if (!allowedRoles.includes(admin.role)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "FORBIDDEN",
            message: "权限不足，无法执行此操作",
          },
        },
        { status: 403 }
      ) as unknown as R;
    }
    return handler(request, admin, context);
  });
}

// ============================================
// 管理端写操作安全增强
// ============================================

/**
 * 管理端敏感操作速率限制
 * 防止管理后台 API 被爆破或 DoS
 *
 * @param key 可选的限流 key 后缀，默认为 "admin-write"
 * @param subject 可选的管理员 ID；认证完成后省略时会自动使用当前管理员
 * @param options 可按端点覆盖配额；不同 key 使用独立桶
 * @returns 通过时返回 null，超限时直接返回 429 Response
 */
export async function checkAdminRateLimit(
  request: NextRequest,
  key: string = "admin-write",
  subject?: string,
  options?: { maxRequests?: number; windowMs?: number }
): Promise<NextResponse | null> {
  const ip = getClientIP(request);
  // 认证后的请求按 adminId 分桶，避免办公室 NAT 下多个管理员共享同一个 IP 桶；
  // 登录、SSO 等未认证请求仍按 IP。
  const adminId = subject || verifiedAdminIds.get(request);
  const identifier = adminId
    ? `${key}:admin:${adminId}`
    : `${key}:${normalizeRateLimitIdentifier(ip)}`;
  const result = await rateLimit(identifier, "default", {
    maxRequests: options?.maxRequests ?? 30,
    windowMs: options?.windowMs ?? 60 * 1000,
    // 管理端包含删除、导出、审批执行等敏感操作：DB 故障时 fail-closed，
    // 不能退化为单实例内存限流导致多实例下配额被放大。
    storageFailureMode: "fail_closed",
  });
  if (!result.success) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" },
      },
      { status: 429 }
    );
  }
  return null;
}

// ============================================
// C端用户认证
// ============================================

/**
 * 从请求中获取用户 Token
 */
export function getUserTokenFromRequest(request: NextRequest): string | null {
  // 优先从 Cookie 获取
  const cookieToken = request.cookies.get(USER_COOKIE_NAME)?.value;
  if (cookieToken) {
    return cookieToken;
  }

  // 回退到 Authorization Header
  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  return null;
}

/**
 * 检查用户账号状态
 */
export async function checkUserStatus(
  userId: string
): Promise<{ valid: boolean; status: UserStatus; reason?: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { status: true },
  });

  if (!user) {
    return { valid: false, status: "SUSPENDED" as UserStatus, reason: "用户不存在" };
  }

  if (user.status === "SUSPENDED") {
    return { valid: false, status: user.status, reason: "账号已被临时冻结" };
  }

  if (user.status === "BANNED") {
    return { valid: false, status: user.status, reason: "账号已被永久封禁" };
  }

  if (user.status === "DELETED") {
    return { valid: false, status: user.status, reason: "账号已注销" };
  }

  return { valid: true, status: user.status };
}

/**
 * 验证请求中的用户认证信息
 * 对非安全方法（POST/PUT/PATCH/DELETE）自动校验 CSRF Token。
 * 使用 Bearer Token 的请求天然防 CSRF，因此豁免 CSRF 校验。
 */
export async function verifyUserAuth(request: NextRequest): Promise<UserJWTPayload | null> {
  const method = request.method?.toUpperCase() ?? "";
  const authHeader = request.headers.get("authorization");
  const isBearerAuth = authHeader?.startsWith("Bearer ") ?? false;

  if (!CSRF_SAFE_METHODS.has(method) && !isBearerAuth && !validateCSRFToken(request)) {
    return null;
  }

  const token = getUserTokenFromRequest(request);
  if (!token) {
    return null;
  }

  const payload = await verifyUserToken(token);
  if (!payload) {
    return null;
  }

  // 校验账号状态
  const statusCheck = await checkUserStatus(payload.id);
  if (!statusCheck.valid) {
    return null;
  }

  // access token 黑名单已由 verifyUserToken 内部检查，此处不重复查询

  return payload;
}

/**
 * 从 Cookie 中获取当前登录用户（完整信息）
 */
export async function getCurrentLoginUser(): Promise<UserInfo | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(USER_COOKIE_NAME)?.value;

  if (!token) {
    return null;
  }

  const payload = await verifyUserToken(token);
  if (!payload) {
    return null;
  }

  // 从数据库获取最新用户信息
  const user = await prisma.user.findUnique({
    where: { id: payload.id },
    select: {
      id: true,
      phone: true,
      nickname: true,
      avatar: true,
      status: true,
    },
  });

  if (!user || user.status !== "ACTIVE") {
    return null;
  }

  // access token 黑名单已由 verifyUserToken 内部检查，此处不重复查询

  return user;
}

/**
 * API 路由保护高阶函数（C端用户）
 */
export interface UserAuthOptions {
  /**
   * 需要当前隐私政策/条款同意后才能访问的高风险数据接口。
   * 登录、consent、profile、注销、密码/设备等账户安全接口不启用。
   */
  requireLegalConsent?: boolean;
}

export function withUserAuth<T extends NextRequest>(
  handler: (request: T, user: UserJWTPayload) => Promise<Response>,
  options: UserAuthOptions = {}
): (request: T) => Promise<Response> {
  return async (request: T) => {
    const method = request.method?.toUpperCase() ?? "";
    const authHeader = request.headers.get("authorization");
    const isBearerAuth = authHeader?.startsWith("Bearer ") ?? false;

    if (!CSRF_SAFE_METHODS.has(method) && !isBearerAuth && !validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const user = await verifyUserAuth(request);

    if (!user) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "UNAUTHORIZED",
            message: "请先登录",
          },
        },
        { status: 401 }
      );
    }

    const pathname = request.nextUrl?.pathname;
    const requireLegalConsent =
      options.requireLegalConsent ?? (pathname ? userRouteRequiresConsent(pathname) : true);
    if (requireLegalConsent) {
      const consent = await getConsentStatus(user.id);
      if (consent.required) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "CONSENT_REQUIRED",
              message: "请先完成隐私政策和服务条款同意",
              consentUri: "/consent",
            },
          },
          { status: 403 }
        );
      }
    }

    return handler(request, user);
  };
}

/**
 * 验证请求中的用户身份（双通道）。
 * 1. 浏览器会话通道：__Host-user_token Cookie（与 verifyUserAuth 完全一致，含 CSRF 校验）
 * 2. 小程序/服务端通道：Authorization: Bearer <OAuth access token>（aud=client_id）
 *
 * 仅用于同时服务 H5（Cookie）与小程序（Bearer）的接口。两条通道互斥：
 * 请求带 Bearer 时只按 OAuth 校验，不再回退 Cookie，避免身份混淆与 CSRF 绕过。
 * OAuth 通道拒绝 M2M 凭证与 DPoP 绑定 token（本层不校验 DPoP proof）。
 */
export interface UserOrOAuthAuthOptions extends UserAuthOptions {
  /** Bearer 通道要求 token scope 包含该值（Cookie 通道不校验） */
  requiredOAuthScope?: string;
  /** Bearer 通道允许的 client_id 白名单；不传则不限制 */
  allowedOAuthClientIds?: readonly string[];
}

export type UserOrOAuthAuthResult =
  | { ok: true; user: UserJWTPayload }
  | { ok: false; code: "UNAUTHORIZED" }
  | { ok: false; code: "ACCOUNT_DISABLED"; message: string }
  | { ok: false; code: "OAUTH_CLIENT_FORBIDDEN"; message: string }
  | { ok: false; code: "OAUTH_SCOPE_MISSING"; message: string };

export async function verifyUserOrOAuthAuth(
  request: NextRequest,
  options: UserOrOAuthAuthOptions = {}
): Promise<UserOrOAuthAuthResult> {
  const authHeader = request.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  // 带 Bearer 时只走 OAuth 通道（小程序无 Cookie），不与 Cookie 会话混用
  if (bearerToken) {
    const payload = await verifyOAuthAccessToken(bearerToken);
    if (!payload || payload.type !== "access_token" || !payload.id) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
    // client_credentials（M2M）没有用户身份；DPoP 绑定 token 需 proof 校验，本通道不支持
    if (payload.client_type === "m2m" || payload.id.startsWith("client:")) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
    if (payload.cnf?.jkt) {
      return { ok: false, code: "UNAUTHORIZED" };
    }
    if (options.allowedOAuthClientIds && options.allowedOAuthClientIds.length > 0) {
      if (!payload.client_id || options.allowedOAuthClientIds.indexOf(payload.client_id) === -1) {
        return {
          ok: false,
          code: "OAUTH_CLIENT_FORBIDDEN",
          message: "当前客户端无权访问该服务，请使用小程序重新进入",
        };
      }
    }
    if (options.requiredOAuthScope) {
      const scopes = (payload.scope || "").split(" ").filter(Boolean);
      if (scopes.indexOf(options.requiredOAuthScope) === -1) {
        // 不回 401：避免客户端误判登录过期而清会话/跳登录（配置缺 scope 时更可诊断）
        return {
          ok: false,
          code: "OAUTH_SCOPE_MISSING",
          message: "登录凭证缺少服务所需权限（membership），请重新登录或联系客服",
        };
      }
    }
    // 与 verifyUserAuth 对齐：补充账号状态校验（verifyOAuthAccessToken 已含黑名单/失效时间/sid 校验）
    const statusCheck = await checkUserStatus(payload.id);
    if (!statusCheck.valid) {
      // 有效 token + 账号不可用：返回 403 让小程序区分“登录过期”与“账号被限制”
      return {
        ok: false,
        code: "ACCOUNT_DISABLED",
        message: statusCheck.reason || "账号状态异常，请联系客服",
      };
    }
    return {
      ok: true,
      user: {
        id: payload.id,
        type: "user",
        iat: payload.iat,
        exp: payload.exp,
        auth_time: payload.auth_time,
      },
    };
  }

  const user = await verifyUserAuth(request);
  return user ? { ok: true, user } : { ok: false, code: "UNAUTHORIZED" };
}

/**
 * API 路由保护高阶函数（C端用户，Cookie 会话 / OAuth Bearer 双通道）。
 * 供 H5（Cookie）与小程序（Bearer）共用的接口使用；鉴权、账号状态、
 * 法律同意校验语义与 withUserAuth 保持一致。
 */
export function withUserOrOAuthAuth<T extends NextRequest>(
  handler: (request: T, user: UserJWTPayload) => Promise<Response>,
  options: UserOrOAuthAuthOptions = {}
): (request: T) => Promise<Response> {
  return async (request: T) => {
    const method = request.method?.toUpperCase() ?? "";
    const authHeader = request.headers.get("authorization");
    const isBearerAuth = authHeader?.startsWith("Bearer ") ?? false;

    if (!CSRF_SAFE_METHODS.has(method) && !isBearerAuth && !validateCSRFToken(request)) {
      return csrfForbiddenResponse();
    }

    const authResult = await verifyUserOrOAuthAuth(request, options);

    if (!authResult.ok) {
      if (
        authResult.code === "ACCOUNT_DISABLED" ||
        authResult.code === "OAUTH_CLIENT_FORBIDDEN" ||
        authResult.code === "OAUTH_SCOPE_MISSING"
      ) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: authResult.code,
              message: authResult.message,
            },
          },
          { status: 403 }
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "UNAUTHORIZED",
            message: "请先登录",
          },
        },
        { status: 401 }
      );
    }

    const user = authResult.user;

    const pathname = request.nextUrl?.pathname;
    const requireLegalConsent =
      options.requireLegalConsent ?? (pathname ? userRouteRequiresConsent(pathname) : true);
    if (requireLegalConsent) {
      const consent = await getConsentStatus(user.id);
      if (consent.required) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "CONSENT_REQUIRED",
              message: "请先完成隐私政策和服务条款同意",
              consentUri: "/consent",
            },
          },
          { status: 403 }
        );
      }
    }

    return handler(request, user);
  };
}
