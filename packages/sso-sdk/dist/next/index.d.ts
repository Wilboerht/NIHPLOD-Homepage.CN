import { NextRequest, NextResponse } from 'next/server';

/**
 * Next.js Middleware 辅助函数
 *
 * 在 Edge Runtime 中运行，自动检测未认证请求并重定向到 SSO 登录页。
 *
 * ⚠️ Edge Runtime 限制：
 * - 不能使用 Node.js crypto 模块
 * - PKCE code_challenge 使用 Web Crypto API 的 crypto.subtle.digest(SHA-256)
 *   （Edge Runtime 18+ 完全支持此 API）
 *
 * ⚠️ 安全须知：middleware 只是 UX 层（未认证重定向的入口优化），
 * 不能作为安全边界。敏感接口必须在 Route Handler / Server Component 中
 * 用 @nihplod/sso-verify 对 access_token 做二次校验。
 *
 * 用法 (src/middleware.ts):
 * ```ts
 * import { createSsoMiddleware } from "@nihplod/sso-sdk/next";
 *
 * export const middleware = createSsoMiddleware({
 *   clientId: "my-app",
 *   ssoBaseUrl: "https://nihplod.cn",
 *   redirectUri: "https://myapp.com/api/auth/callback",
 *   publicPaths: ["/", "/public", "/api/public"],
 * });
 * ```
 */

interface SsoMiddlewareConfig {
    /** OAuth Client ID */
    clientId: string;
    /** SSO 中心地址 */
    ssoBaseUrl: string;
    /** 回调 URL（须与注册的 redirect_uri 一致） */
    redirectUri: string;
    /** 请求的 scope（空格分隔），默认 "openid profile" */
    scopes?: string;
    /**
     * 公开路由前缀（不需要认证）。
     *
     * 注意：/api/ 下的路径永不按静态资源扩展名（.js/.css/...）放行；
     * 如需公开某个 API 路径，必须在此显式列出。
     */
    publicPaths?: string[];
    /** 回调路径（不触发重定向），默认 "/api/auth/callback" */
    callbackPath?: string;
    /**
     * 主站用户会话 Cookie 名称，用于检测是否已有 SSO 会话。
     * 默认 "__Host-user_token"（与主站 C 端登录 Cookie 一致）。
     *
     * @deprecated 该「主站会话 Cookie 快速通道」已移除，此选项不再生效：
     * 1. `__Host-user_token` 存的是主站内部 token（type="user", aud="user"），
     *    introspect 端点只接受 type="access_token"，校验必然返回 inactive；
     * 2. `__Host-` Cookie 不会下发到子域/其他域名，跨域子项目根本收不到。
     * 该分支永不命中，却让每个请求白付一次 introspection 往返并被负缓存 30s。
     * 保留字段仅为兼容旧配置，请勿使用；会话检测以本站 access_token Cookie 为准。
     */
    ssoCookieName?: string;
    /**
     * OAuth Client Secret（Confidential Client 使用）
     * 浏览器端 Public Client 应省略。
     */
    clientSecret?: string;
    /**
     * 是否对 ssoCookieName 对应的主站 Cookie 进行 Introspection 二次验证。
     * 默认 true（推荐）。设为 false 时仅检查 Cookie 存在性，延迟最低但可能放行
     * 已失效/被撤销的会话 —— 中间件本质上只是 UX 层，敏感数据必须在
     * Route Handler / Server Component 中二次校验。
     *
     * @deprecated 随「主站会话 Cookie 快速通道」一并移除（见 ssoCookieName），
     * 此选项不再生效。保留字段仅为兼容旧配置，请勿使用。
     */
    validateSsoCookie?: boolean;
    /**
     * Introspection 不可达（网络异常/超时/5xx，token 有效性未确证）时的策略。
     *
     * 默认 false（fail-open）：对已持有 access_token Cookie 的请求放行——
     * middleware 只是 UX 层，敏感接口的鉴权由 Route Handler / Server Component
     * 兜底，此时重定向到一个同样不可达的 SSO 中心没有意义。
     *
     * 设为 true（fail-closed）时：对持有 access_token Cookie 的请求返回
     * 502 错误页而不是放行。适用于对可用性敏感、宁可拒绝也不放行的场景。
     * 注意 fail-closed 只影响「不可达」这一种结果；token 确证无效（inactive）
     * 无论该选项如何都会清除 Cookie 并重定向到 SSO 登录。
     *
     * ⚠️ 无论取何值，middleware 都只是 UX 层：敏感接口必须在
     * Route Handler / Server Component 中用 @nihplod/sso-verify 二次校验。
     */
    failClosedOnIntrospectionError?: boolean;
    /** Access Token Cookie 名称，默认 __Host-nihplod_sso_at */
    accessTokenCookieName?: string;
    /** State Cookie 名称，默认 __Host-nihplod_sso_state */
    stateCookieName?: string;
    /** OIDC Nonce Cookie 名称，默认 __Host-nihplod_sso_nonce */
    nonceCookieName?: string;
    /** Return URL Cookie 名称，默认 __Host-nihplod_sso_return */
    returnUrlCookieName?: string;
    /** PKCE Verifier Cookie 名称，默认 __Secure-nihplod_sso_verifier */
    verifierCookieName?: string;
    /**
     * 本地 HTTP 开发模式（默认 false）。
     *
     * ⚠️ 仅限 http://localhost 开发：关闭 Cookie 的 Secure 属性并去除
     * __Host-/__Secure- 前缀（浏览器拒绝在 HTTP 下写入带这两个前缀的 Cookie，
     * 否则会出现「登录后 cookie 写不进去 → middleware 永远判定未登录 →
     * 反复跳 SSO」的无限重定向）。开启时启动告警；生产环境严禁启用——
     * 生产环境（NODE_ENV=production 且 ssoBaseUrl 为 https）下该开关会被
     * 强制忽略并告警，仍走 secure cookie。
     * middleware / callback / logout 三处配置需保持一致。
     */
    insecureLocalDev?: boolean;
    /**
     * 服务端到服务端调用的内网地址（可选，如 http://127.0.0.1:3000）。
     * 仅用于 introspect 等服务器间请求；浏览器跳转（authorize）仍使用
     * ssoBaseUrl 公网地址。适用于子站与 SSO 中心同机/同内网部署。
     */
    serverBaseUrl?: string;
}
declare function createSsoMiddleware(config: SsoMiddlewareConfig): (request: NextRequest) => Promise<NextResponse<unknown>>;

/**
 * App Router 回调 Route Handler
 *
 * 在 /api/auth/callback 路由中处理 OAuth 回调：
 * 1. 验证 state 参数
 * 2. 用授权码交换 token
 * 3. 设置 session cookie
 * 4. 重定向到原始页面
 *
 * ⚠️ 此 handler 仅运行在 Node.js Runtime（非 Edge），可以使用 crypto.subtle。
 *
 * 用法 (src/app/api/auth/callback/route.ts):
 * ```ts
 * import { createCallbackRouteHandler } from "@nihplod/sso-sdk/next";
 *
 * export const GET = createCallbackRouteHandler({
 *   clientId: "my-app",
 *   ssoBaseUrl: "https://nihplod.cn",
 *   redirectUri: "https://myapp.com/api/auth/callback",
 *   tokenCookieName: "nihplod_sso_at",
 * });
 * ```
 */

interface CallbackRouteConfig {
    /** OAuth Client ID */
    clientId: string;
    /** SSO 中心地址 */
    ssoBaseUrl: string;
    /** 回调 URL（须与注册的 redirect_uri 一致） */
    redirectUri: string;
    /**
     * OAuth Client Secret（可选）。
     * 对于 Confidential Client（BFF/Next.js），应传入 clientSecret
     * 以提供第二因素认证。对于 Public Client（SPA），应省略此字段。
     */
    clientSecret?: string;
    /** 成功回调后重定向的默认路径，默认 "/" */
    defaultReturnPath?: string;
    /** Access Token Cookie 名称，默认 __Host-nihplod_sso_at */
    accessTokenCookieName?: string;
    /** Refresh Token Cookie 名称，默认 __Host-nihplod_sso_rt */
    refreshTokenCookieName?: string;
    /** ID Token Cookie 名称，默认 __Host-nihplod_sso_id */
    idTokenCookieName?: string;
    /** State Cookie 名称，默认 __Host-nihplod_sso_state */
    stateCookieName?: string;
    /** OIDC Nonce Cookie 名称，默认 __Host-nihplod_sso_nonce（须与 createSsoMiddleware 一致） */
    nonceCookieName?: string;
    /** Return URL Cookie 名称，默认 __Host-nihplod_sso_return */
    returnUrlCookieName?: string;
    /** PKCE Verifier Cookie 名称，默认 __Secure-nihplod_sso_verifier */
    verifierCookieName?: string;
    /**
     * 请求的 OAuth scope（空格分隔），建议与 createSsoMiddleware 的 scopes 保持一致。
     * 仅当**显式配置**且包含 openid 时回调才强制要求 token 响应携带 id_token（fail-closed）；
     * 未配置时保持兼容行为（id_token 存在则校验，缺失不拒绝），避免升级后旧接入方登录失败。
     */
    scopes?: string;
    /**
     * 本地 HTTP 开发模式（默认 false）。关闭 Cookie 的 Secure 属性并去除
     * __Host-/__Secure- 前缀；必须与 createSsoMiddleware 的配置保持一致，
     * 否则读不到 middleware 写入的 state/verifier Cookie。生产严禁启用——
     * 生产环境（NODE_ENV=production 且 ssoBaseUrl 为 https）下该开关会被
     * 强制忽略并告警。
     */
    insecureLocalDev?: boolean;
    /**
     * 服务端到服务端调用的内网地址（可选，如 http://127.0.0.1:3000）。
     * 仅用于 token 交换等服务器间请求；浏览器跳转仍使用 ssoBaseUrl 公网地址。
     */
    serverBaseUrl?: string;
    /**
     * 自定义回调错误响应（可选）。
     * 传入后优先生效；返回 undefined 时回退默认行为。
     * 默认行为：浏览器导航（Accept 含 text/html 且未带 ?format=json）渲染内置中文错误页
     * （含"重新登录"入口）；其他请求（fetch/自动化）返回 JSON，保持 API 兼容。
     */
    renderErrorPage?: (ctx: {
        error: string;
        errorDescription: string;
        status: number;
        request: NextRequest;
    }) => Response | undefined | Promise<Response | undefined>;
    /** 调试日志开关（默认 false）：回调失败时输出服务端告警日志，便于定位配置/流程问题 */
    debug?: boolean;
}
declare function createCallbackRouteHandler(config: CallbackRouteConfig): (request: NextRequest) => Promise<NextResponse<unknown>>;

/**
 * App Router Refresh Route Handler
 *
 * 使用 httpOnly refresh cookie 在服务端换取新的 access/refresh/id token，
 * 并更新 Cookie。适用于 Next.js BFF/Confidential Client：token 不暴露给浏览器 JS。
 *
 * 用法 (src/app/api/auth/refresh/route.ts):
 * ```ts
 * import { createRefreshRouteHandler } from "@nihplod/sso-sdk/next";
 *
 * export const POST = createRefreshRouteHandler({
 *   clientId: process.env.SSO_CLIENT_ID!,
 *   clientSecret: process.env.SSO_CLIENT_SECRET,
 *   ssoBaseUrl: "https://nihplod.cn",
 *   redirectUri: "https://myapp.com/api/auth/callback",
 * });
 * ```
 */

interface RefreshRouteConfig {
    /** OAuth Client ID */
    clientId: string;
    /** SSO 中心地址 */
    ssoBaseUrl: string;
    /** 回调 URL（用于同源校验，必须与注册的 redirect_uri 一致） */
    redirectUri: string;
    /** OAuth Client Secret（Confidential Client 必填） */
    clientSecret?: string;
    /** Access Token Cookie 名称，默认 __Host-nihplod_sso_at */
    accessTokenCookieName?: string;
    /** Refresh Token Cookie 名称，默认 __Host-nihplod_sso_rt */
    refreshTokenCookieName?: string;
    /** ID Token Cookie 名称，默认 __Host-nihplod_sso_id */
    idTokenCookieName?: string;
    /**
     * 本地 HTTP 开发模式（默认 false）。必须与 middleware / callback / logout 配置一致。
     * 生产环境（NODE_ENV=production 且 ssoBaseUrl 为 https）下会被强制忽略并告警。
     */
    insecureLocalDev?: boolean;
    /**
     * 服务端到服务端调用的内网地址（可选，如 http://127.0.0.1:3000）。
     * 仅用于 token 交换；浏览器跳转仍使用 ssoBaseUrl 公网地址。
     */
    serverBaseUrl?: string;
    /** 调试日志开关（默认 false） */
    debug?: boolean;
}
declare function createRefreshRouteHandler(config: RefreshRouteConfig): (request: NextRequest) => Promise<NextResponse>;

/**
 * App Router 登出 Route Handler
 *
 * 在 /api/auth/logout 路由中处理本地登出 + RP-Initiated Logout：
 * 1. 从 cookie 读取 refresh_token 并调用 revocation_endpoint 撤销
 * 2. 清除所有 SSO cookie
 * 3. 按退出范围（defaultScope / 表单 global 字段）决定：
 *    - "local"（默认）：仅退出本站，重定向回本站首页
 *    - "global"：重定向到 SSO 中心 end-session，全局退出所有 NIHPLOD 平台
 *
 * 用法 (src/app/api/auth/logout/route.ts):
 * ```ts
 * import { createLogoutRouteHandler } from "@nihplod/sso-sdk/next";
 *
 * const handler = createLogoutRouteHandler({
 *   clientId: "my-app",
 *   clientSecret: "optional-secret",
 *   ssoBaseUrl: "https://nihplod.cn",
 *   redirectUri: "https://myapp.com/api/auth/callback",
 *   postLogoutRedirectUri: "https://myapp.com/",
 * });
 *
 * // 推荐使用 POST 触发登出（防登出 CSRF）；GET 不执行登出，仅返回确认页
 * export const GET = handler;
 * export const POST = handler;
 * ```
 */

interface LogoutRouteConfig {
    /** OAuth Client ID */
    clientId: string;
    /** SSO 中心地址 */
    ssoBaseUrl: string;
    /** 回调 URL（与注册 redirect_uri 一致，用于构造 post_logout_redirect_uri） */
    redirectUri: string;
    /**
     * OAuth Client Secret（可选）。
     * 撤销 refresh_token 时，Confidential Client 需要认证。
     */
    clientSecret?: string;
    /** 登出后跳转回子项目的地址，默认取 redirectUri 的 origin */
    postLogoutRedirectUri?: string;
    /**
     * 默认退出范围（默认 "local"）：
     * - "local"：仅退出本站（撤销 refresh_token + 清本地 cookie），不跳转 SSO 中心；
     * - "global"：同时跳转 SSO 中心 end-session 全局退出（RP-Initiated Logout）。
     * 用户可在 GET 确认页勾选"同时退出所有 NIHPLOD 平台"后通过表单字段
     * global=1 覆盖默认值；POST 表单携带 global 字段时以表单为准。
     */
    defaultScope?: "local" | "global";
    /**
     * @deprecated 请改用 defaultScope（true → "global"，false → "local"）。
     * 仅为兼容保留；与 defaultScope 同时传入时以 defaultScope 为准。
     */
    redirectToSso?: boolean;
    /** Access Token Cookie 名称 */
    accessTokenCookieName?: string;
    /** Refresh Token Cookie 名称 */
    refreshTokenCookieName?: string;
    /** ID Token Cookie 名称，默认 __Host-nihplod_sso_id */
    idTokenCookieName?: string;
    /** State Cookie 名称 */
    stateCookieName?: string;
    /** OIDC Nonce Cookie 名称，默认 __Host-nihplod_sso_nonce（须与 middleware/callback 一致） */
    nonceCookieName?: string;
    /** Return URL Cookie 名称 */
    returnUrlCookieName?: string;
    /** PKCE Verifier Cookie 名称 */
    verifierCookieName?: string;
    /** 回调路径（用于清除 verifier cookie），默认 "/api/auth/callback" */
    callbackPath?: string;
    /** Logout State Cookie 名称（RP-Initiated Logout CSRF 防护），默认 __Host-nihplod_sso_logout_state */
    logoutStateCookieName?: string;
    /** 撤销失败后的短期 httpOnly 重试 Cookie，默认 __Host-nihplod_sso_pending_revoke */
    pendingRevocationCookieName?: string;
    /**
     * 服务端到服务端调用的内网地址（可选，如 http://127.0.0.1:3000）。
     * 仅用于 discovery / revocation 等服务器间请求；浏览器跳转
     * （end-session 等）始终使用 ssoBaseUrl 公网地址。
     * 适用于子站与 SSO 中心同机/同内网部署：避免经公网代理回源的延迟。
     */
    serverBaseUrl?: string;
    /**
     * 本地 HTTP 开发模式（默认 false）。关闭 Cookie 的 Secure 属性并去除
     * __Host-/__Secure- 前缀；必须与 middleware / callback 的配置保持一致，
     * 否则无法清除它们写入的 Cookie。生产严禁启用——生产环境
     * （NODE_ENV=production 且 ssoBaseUrl 为 https）下该开关会被强制忽略并告警。
     */
    insecureLocalDev?: boolean;
}
declare function createLogoutRouteHandler(config: LogoutRouteConfig): (request: NextRequest) => Promise<NextResponse<unknown>>;

/** 验证通过的 logout_token 负载（仅暴露子站清会话所需的标识） */
interface LogoutTokenPayload {
    sub?: string;
    sid?: string;
}
/**
 * jti 防重放存储接口（可注入）。
 *
 * 默认实现是进程内 Map（per-instance）：多实例 / Serverless 部署下各实例
 * 互不可见，重放检查形同虚设，必须注入共享存储（如 Redis）。
 * key 为 `${issuer}:${jti}`，ttlSeconds 为建议过期时间（logout_token exp + 60s 宽限）。
 */
interface LogoutJtiStore {
    has(key: string): Promise<boolean> | boolean;
    add(key: string, ttlSeconds: number): Promise<void> | void;
    /**
     * 原子 check-and-set（如 Redis `SET key 1 NX EX ttl`）：返回 false 表示
     * key 已存在（判重放）。提供时优先使用；缺失时回退 has+add
     * （非原子，仅单实例部署可接受：并发窗口内同一 jti 可能双双通过）。
     */
    addIfAbsent?(key: string, ttlSeconds: number): Promise<boolean> | boolean;
    /**
     * 释放已记录的 key。onLogout 钩子失败后需要允许 IdP 用同一 logout_token
     * 重投，SDK 会调用此方法；未实现时 IdP 重投将被重放检查以 400 拒绝。
     */
    remove?(key: string): Promise<void> | void;
}

/**
 * App Router Backchannel Logout 接收端 Route Handler
 *
 * 接收 SSO 中心在用户全局登出 / 撤销授权时推送的 logout_token
 * （OIDC Back-Channel Logout 1.0），验证通过后清除本站 SSO cookie 并
 * 调用 onLogout 钩子（子站在钩子里清除自己的本地会话，如数据库 session）。
 *
 * 前置条件：在 SSO 中心管理后台为本 client 注册 backchannelLogoutUri
 * 指向本路由的公网地址（必须 HTTPS）。
 *
 * 用法 (src/app/api/auth/backchannel-logout/route.ts):
 * ```ts
 * import { createBackchannelLogoutRouteHandler } from "@nihplod/sso-sdk/next";
 *
 * export const POST = createBackchannelLogoutRouteHandler({
 *   clientId: "my-app",
 *   ssoBaseUrl: "https://nihplod.cn",
 *   onLogout: async ({ sub, sid }) => {
 *     // 清除子站本地会话（按 sub 或 sid 定位）
 *   },
 * });
 * ```
 */

interface BackchannelLogoutRouteConfig {
    /** OAuth Client ID（logout_token 的 aud 必须等于它） */
    clientId: string;
    /** SSO 中心地址（Discovery / JWKS 基准） */
    ssoBaseUrl: string;
    /**
     * 登出通知钩子：logout_token 验证通过后调用，
     * 子站在此处按 sub / sid 清除自己的本地会话（数据库 session 等）。
     * 抛错时返回 500，让 IdP 重投。
     */
    onLogout?: (payload: LogoutTokenPayload, request: NextRequest) => void | Promise<void>;
    /** Access Token Cookie 名称 */
    accessTokenCookieName?: string;
    /** Refresh Token Cookie 名称 */
    refreshTokenCookieName?: string;
    /** ID Token Cookie 名称，默认 __Host-nihplod_sso_id */
    idTokenCookieName?: string;
    /**
     * jti 防重放存储（可选）。
     *
     * 默认实现是进程内 Map（per-instance）：多实例 / Serverless 部署下各实例
     * 互不可见，重放保护形同虚设（IdP 重投/攻击者重放到另一实例会被当作首次）。
     * 这类部署 MUST 注入共享存储（如 Redis：addIfAbsent = `SET key 1 NX EX ttl`，
     * remove = `DEL key`——onLogout 失败时用于释放 jti 允许 IdP 重投）。
     */
    jtiStore?: LogoutJtiStore;
    /**
     * 本地 HTTP 开发模式（默认 false）。关闭 Cookie 的 Secure 属性并去除
     * __Host-/__Secure- 前缀；必须与 middleware / callback / logout 的配置保持一致。
     * 生产严禁启用——生产环境（NODE_ENV=production 且 ssoBaseUrl 为 https）下
     * 该开关会被强制忽略并告警。
     */
    insecureLocalDev?: boolean;
}
declare function createBackchannelLogoutRouteHandler(config: BackchannelLogoutRouteConfig): (request: NextRequest) => Promise<NextResponse<unknown>>;

/**
 * Next.js 集成默认 Cookie 名称
 *
 * 除 verifier 外统一使用 __Host- 前缀，要求：
 * - Secure
 * - Path=/
 * - 无 Domain 属性
 *
 * verifier 需要写入回调路径（非 /），因此使用 __Secure- 前缀。
 */
declare const DEFAULT_ACCESS_TOKEN_COOKIE_NAME = "__Host-nihplod_sso_at";
declare const DEFAULT_REFRESH_TOKEN_COOKIE_NAME = "__Host-nihplod_sso_rt";
declare const DEFAULT_ID_TOKEN_COOKIE_NAME = "__Host-nihplod_sso_id";
declare const DEFAULT_STATE_COOKIE_NAME = "__Host-nihplod_sso_state";
declare const DEFAULT_NONCE_COOKIE_NAME = "__Host-nihplod_sso_nonce";
declare const DEFAULT_RETURN_COOKIE_NAME = "__Host-nihplod_sso_return";
declare const DEFAULT_VERIFIER_COOKIE_NAME = "__Secure-nihplod_sso_verifier";
declare const DEFAULT_LOGOUT_STATE_COOKIE_NAME = "__Host-nihplod_sso_logout_state";
/**
 * insecureLocalDev 场景：去除 __Host-/__Secure- 前缀。
 * 浏览器强制要求带这两个前缀的 Cookie 必须设置 Secure，
 * HTTP 本地开发时若保留前缀，即使 secure=false 也会被拒绝写入。
 */
declare function toInsecureCookieName(name: string): string;
/** __Host- 前缀 Cookie 的安全选项（Path 必须为 /） */
declare function getHostCookieOptions(maxAge?: number, secure?: boolean): {
    httpOnly: true;
    secure: boolean;
    sameSite: "lax";
    path: "/";
    maxAge?: number;
};
/** __Secure- 前缀 Cookie 的安全选项（允许自定义 Path） */
declare function getSecureCookieOptions(maxAge?: number, path?: string, secure?: boolean): {
    httpOnly: true;
    secure: boolean;
    sameSite: "lax";
    path: string;
    maxAge?: number;
};

export { type BackchannelLogoutRouteConfig, type CallbackRouteConfig, DEFAULT_ACCESS_TOKEN_COOKIE_NAME, DEFAULT_ID_TOKEN_COOKIE_NAME, DEFAULT_LOGOUT_STATE_COOKIE_NAME, DEFAULT_NONCE_COOKIE_NAME, DEFAULT_REFRESH_TOKEN_COOKIE_NAME, DEFAULT_RETURN_COOKIE_NAME, DEFAULT_STATE_COOKIE_NAME, DEFAULT_VERIFIER_COOKIE_NAME, type LogoutJtiStore, type LogoutRouteConfig, type RefreshRouteConfig, type SsoMiddlewareConfig, createBackchannelLogoutRouteHandler, createCallbackRouteHandler, createLogoutRouteHandler, createRefreshRouteHandler, createSsoMiddleware, getHostCookieOptions, getSecureCookieOptions, toInsecureCookieName };
