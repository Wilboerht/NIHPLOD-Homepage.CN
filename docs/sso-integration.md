# SSO 子项目接入指南

NIHPLOD 统一认证中心 OAuth 2.0 接入文档。5 分钟快速接入，安全省心。

## 前置条件

1. 在 [管理后台](/admin/oauth-clients) 注册 OAuth Client
2. 记录 `clientId`；浏览器端 SPA（Public Client）**不需要** `clientSecret`，BFF / Next.js 等 Confidential Client 需要
3. 配置至少一个 `redirect_uri`（回调 URL）

## 快速开始

### 1. 安装 SDK

```bash
npm install @nihplod/sso-sdk
```

### 2. 初始化

```typescript
import { SsoClient } from "@nihplod/sso-sdk";

const sso = new SsoClient({
  clientId: "your-client-id",           // 从管理后台获取
  redirectUri: "https://yourapp.com/callback",
  ssoBaseUrl: "https://nihplod.cn",
  scopes: "openid profile phone",       // 按需请求
});
```

### 3. 发起登录

```typescript
// 跳转到 SSO 登录页
await sso.login();
// 或指定登录后返回地址
await sso.login("/dashboard");
```

### 4. 处理回调

在回调页面 URL（如 `/callback`）中：

```typescript
// 解析回调 URL 并交换 token
const tokenData = await sso.handleCallback(window.location.href);

// 获取用户信息
const user = await sso.getUserInfo();
console.log(user.nickname); // "张三"
```

### 5. 检查登录状态

```typescript
if (sso.isAuthenticated()) {
  // 已登录
}
```

### 6. 登出

```typescript
// 清除本地 token
await sso.logout();
// 同时登出 SSO 中心
await sso.logout(true);
```

---

## Client 类型选择

管理后台创建 Client 时必须选择应用类型，这决定了 token 端点的认证方式。

### Confidential Client（默认）

适用场景：Next.js App Router、BFF、服务端应用、桌面端原生应用等**拥有可信后端**的项目。

- 创建时勾选 **Confidential Client**
- 必须安全保存 `clientSecret`，仅在后端使用
- Token 端点需要携带 `client_id` + `client_secret`
- 后端推荐通过 Introspection 端点或 RS256 + JWKS 验证 access_token

```typescript
import { SsoClient } from "@nihplod/sso-sdk";

// 仅在服务端构建 SsoClient 时使用 clientSecret
const sso = new SsoClient({
  clientId: "your-client-id",
  clientSecret: process.env.SSO_CLIENT_SECRET, // 不可泄露到前端
  redirectUri: "https://yourapp.com/api/auth/callback",
  ssoBaseUrl: "https://nihplod.cn",
  scopes: "openid profile",
});
```

### Public Client

适用场景：React SPA、Vue SPA、移动端 H5、桌面端 Electron 等**无可信后端**的项目。

- 创建时勾选 **Public Client**
- **不需要也不应该传入 clientSecret**；前端代码中暴露 clientSecret 属于安全事故
- 依赖 PKCE S256 保护授权码流程
- token 端点只传 `client_id`，不传 `client_secret`

```typescript
import { SsoClient } from "@nihplod/sso-sdk";

// 浏览器端 SPA：不传 clientSecret
const sso = new SsoClient({
  clientId: "your-client-id",
  redirectUri: "https://yourapp.com/callback",
  ssoBaseUrl: "https://nihplod.cn",
  scopes: "openid profile",
});
```

### 类型选错怎么办？

可在 [管理后台](/admin/oauth-clients) 编辑 Client 切换类型。注意：**当前切换类型只更新类型标记，不会自动生成或作废 clientSecret**（创建 Client 时无论类型都会生成一个仅展示一次的 secret）。切换后：

- Confidential → Public：停止使用 clientSecret（token 端点只传 `client_id`），前后端配置同步移除 secret；建议随后轮换一次密钥，避免旧 secret 继续有效
- Public → Confidential：必须先使用"轮换密钥"生成并安全保存新的 clientSecret 再启用；创建时生成、可能已外泄的旧 secret 不会自动失效

---

## React 集成

### Provider 方式

```tsx
import { SsoProvider, useSso, CallbackPage } from "@nihplod/sso-sdk/react";

function App() {
  return (
    <SsoProvider
      config={{
        clientId: "your-client-id",
        // 浏览器端 SPA 为 Public Client，无需 clientSecret
        redirectUri: "https://yourapp.com/callback",
        ssoBaseUrl: "https://nihplod.cn",
        scopes: "openid profile",
      }}
    >
      <Router>
        <Route path="/callback" element={<CallbackPage />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/" element={<Home />} />
      </Router>
    </SsoProvider>
  );
}
```

### useSso Hook

```tsx
function Home() {
  const { user, isAuthenticated, isLoading, login, logout } = useSso();

  if (isLoading) return <div>加载中...</div>;

  if (!isAuthenticated) {
    return <button onClick={() => login()}>使用 NIHPLOD 账号登录</button>;
  }

  return (
    <div>
      <p>欢迎, {user?.nickname}</p>
      <button onClick={() => logout()}>登出</button>
    </div>
  );
}
```

### 路由保护

```tsx
import { RequireAuth, withAuth } from "@nihplod/sso-sdk/react";

// 方式一：组件包裹
function Dashboard() {
  return (
    <RequireAuth>
      <SecretContent />
    </RequireAuth>
  );
}

// 方式二：HOC
function ProfilePage() {
  return <div>个人中心</div>;
}
export default withAuth(ProfilePage);
```

---

## Next.js 集成

### Middleware 方式（全站保护）

```typescript
// src/middleware.ts
import { createSsoMiddleware } from "@nihplod/sso-sdk/next";

export const middleware = createSsoMiddleware({
  clientId: process.env.SSO_CLIENT_ID!,
  // Confidential Client（BFF/Next.js）建议传入 clientSecret
  clientSecret: process.env.SSO_CLIENT_SECRET,
  ssoBaseUrl: process.env.SSO_BASE_URL || "https://nihplod.cn",
  redirectUri: process.env.SSO_REDIRECT_URI || "https://yourapp.com/api/auth/callback",
  publicPaths: ["/", "/public", "/api/auth/logout", "/api/auth/backchannel-logout"], // 不需要登录的路径
  // ⚠️ 校验强度说明：
  // - middleware 对子项目自身的 access_token Cookie（回调 handler 写入的）始终做
  //   Introspection 校验（每请求一次网络调用，有最长 30s 的进程内缓存，且不超过 token 自身 exp）。
  // - ⚠️ middleware 只是 UX 层：敏感接口必须在 Route Handler / Server Component 中
  //   用 @nihplod/sso-verify 二次校验。
  // - failClosedOnIntrospectionError（默认 false）：Introspection 不可达
  //   （网络异常/超时/5xx）时，对持有 access_token Cookie 的请求是放行（fail-open）
  //   还是返回 502（fail-closed）。token 确证无效时不受此影响，仍清除 Cookie 并重定向。
  // failClosedOnIntrospectionError: true,
  // 注：validateSsoCookie / ssoCookieName 已废弃（主站会话 Cookie 快速通道从未生效，
  // 已移除；保留配置仅作兼容，传入会输出废弃告警）。
  // 本地 HTTP 开发（http://localhost）需开启 insecureLocalDev（middleware/callback/logout
  // 三处同时设置），否则浏览器拒绝写入 Secure Cookie，middleware 会永远判定未登录而
  // 反复跳转 SSO（详见下方说明）。生产严禁启用。
  // insecureLocalDev: true,
});

export const config = {
  matcher: ["/((?!_next|favicon.ico).*)", "/api/auth/:path*"],
};
```

> Next.js 16 已将 `middleware.ts` 弃用并更名为 `proxy.ts`：相同样例在 Next 16 中应写入 `src/proxy.ts`，并改为 `export const proxy = createSsoMiddleware(...)`；Next 14/15 仍可使用 middleware 写法。仓库 `examples/nextjs-app` 已按 proxy 约定实现。

> **Token 过期后的预期行为**：Middleware **不会刷新 token**。当 access_token Cookie 过期
> 或 Introspection 判定失效时，Middleware 会清除该 Cookie 并重定向到 `/api/oauth/authorize`；
> 由于用户在主站仍持有 SSO 会话，authorize 端点会立即携带新授权码 302 回来（silent re-auth），
> 回调 handler 重新写入 Cookie —— 用户通常只感知到一次快速跳转，无需任何额外处理。

### 回调 Route Handler

```typescript
// src/app/api/auth/callback/route.ts
import { createCallbackRouteHandler } from "@nihplod/sso-sdk/next";

export const runtime = "nodejs";

export const GET = createCallbackRouteHandler({
  clientId: process.env.SSO_CLIENT_ID!,
  // Confidential Client 必须传入 clientSecret；Public Client 省略
  clientSecret: process.env.SSO_CLIENT_SECRET,
  ssoBaseUrl: process.env.SSO_BASE_URL || "https://nihplod.cn",
  redirectUri: process.env.SSO_REDIRECT_URI || "https://yourapp.com/api/auth/callback",
});
```

### 刷新 Route Handler（可选，BFF 推荐）

回调 handler 会把 refresh_token 写入 httpOnly Cookie；如需在服务端主动刷新（而不是等
middleware 静默重授权），可挂载刷新路由：

```typescript
// src/app/api/auth/refresh/route.ts
import { createRefreshRouteHandler } from "@nihplod/sso-sdk/next";

export const runtime = "nodejs";

export const POST = createRefreshRouteHandler({
  clientId: process.env.SSO_CLIENT_ID!,
  clientSecret: process.env.SSO_CLIENT_SECRET,
  ssoBaseUrl: process.env.SSO_BASE_URL || "https://nihplod.cn",
  redirectUri: process.env.SSO_REDIRECT_URI || "https://yourapp.com/api/auth/callback",
});
```

该端点仅接受同源 POST，使用 refresh cookie 换取新 token 并更新 Cookie，不向浏览器 JS
返回 token；`invalid_grant` 等不可恢复错误会清除认证 Cookie。

### 登出 Route Handler

```typescript
// src/app/api/auth/logout/route.ts
import { createLogoutRouteHandler } from "@nihplod/sso-sdk/next";

export const runtime = "nodejs";

const logoutHandler = createLogoutRouteHandler({
  clientId: process.env.SSO_CLIENT_ID!,
  clientSecret: process.env.SSO_CLIENT_SECRET,
  ssoBaseUrl: process.env.SSO_BASE_URL || "https://nihplod.cn",
  redirectUri: process.env.SSO_REDIRECT_URI || "https://yourapp.com/api/auth/callback",
  postLogoutRedirectUri: process.env.SSO_POST_LOGOUT_REDIRECT_URI || "https://yourapp.com/",
  redirectToSso: true,
});

export const GET = logoutHandler;  // 兼容 OIDC RP-Initiated Logout（GET）
export const POST = logoutHandler; // UI 层推荐用 POST 触发，避免 GET 被跨站请求滥用（CSRF）
```

> ⚠️ 本地开发使用 `http://localhost` 时，浏览器会拒绝 `Secure` Cookie——且 `__Host-`/`__Secure-` 前缀的 Cookie 缺少 `Secure` 属性时会被直接拒写（Chrome/Edge/Firefox 均强制；部分浏览器把 localhost 视为 secure context 而接受普通 `Secure` Cookie，但任何浏览器都不会接受无前缀要求却缺 Secure 的前缀 Cookie）。**后果**：登录回调看似成功，但 Cookie 根本写不进去，Middleware 永远判定未登录，于是反复跳转 SSO 授权页形成无限重定向。
>
> 解决办法（二选一）：
> 1. 在 `createSsoMiddleware` / `createCallbackRouteHandler` / `createLogoutRouteHandler` 三处同时设置 `insecureLocalDev: true`（关闭 Secure 并去除前缀，启动时打印告警；**生产必须移除**）；
> 2. 或手动绕过：在 `.env.local` 使用 HTTPS 地址（如 `next dev --experimental-https`），或自行覆写 `accessTokenCookieName` 等配置为无前缀名称并自行处理 Secure 属性。

---

## 分层退出模型

SSO 中心区分两种退出语义，子项目应按场景选择：

### 本站退出（Local Logout）

仅清除子站自身的登录态：删除本地会话/Cookie 中的 token，并调用 `/api/oauth/revoke` 撤销本站 refresh_token（SDK 的 `sso.logout()` 默认行为）。**不动 IdP 侧会话**，用户在其他子站和官网的登录不受影响。适用于子站界面上常规的"退出登录"按钮。

撤销请求会针对网络错误、5xx、429 重试一次。若仍未确认，SPA `logout()` 抛出 `revocation_failed`（本地认证 token 已清除，待撤销 refresh token 单独短期保存，再次调用 `logout()` 会重试）；Next.js 本地登出返回 503 + `REVOCATION_FAILED`，同时清除本地认证 Cookie，并把待撤销 token 写入独立的 10 分钟 httpOnly Cookie，后续 POST 登出可凭它重试，刷新接口不会读取该 Cookie。全局登出不会因本站撤销失败而中断，响应以 `X-SSO-Revocation: failed` 标记该不确定性。调用方应展示重试/运维提示，不能把它当作服务端凭证已确认失效。

### 全局退出（Global Logout）

走 OIDC RP-Initiated Logout：重定向到 end_session_endpoint（SDK 的 `sso.logout(true)` / `createLogoutRouteHandler` 的 `redirectToSso: true`）。用户在官网 `/logout` 确认后，SSO 中心清除 IdP 会话、撤销 refresh token，并通过 Backchannel Logout 通知相关 RP。

官网 `/logout` 确认页默认只退出**当前设备**：能从 `id_token_hint` 解析出 `sid` 时，仅撤销该 sid 的 OAuthSession/refresh_token 并 backchannel 通知该 client；无 `sid` 的旧流程回退为撤销该 client 的全部会话。用户可勾选"同时退出所有设备和已授权的平台"升级为全设备登出（撤销全部 refresh token 并通知**所有**已授权的活跃 client）。官网账户中心的"强制下线设备"也会对被踢设备关联的 client 发送 backchannel 通知。

**RP 级登出语义**：子项目调 `end_session_endpoint` 的免确认快速通道（`id_token_hint` 未过期、`aud` 匹配且 `sub` 与当前会话一致）只退出**该子项目当前会话**：`id_token_hint` 携带 `sid` 时仅撤销该 sid 的 OAuthSession 并 backchannel 通知；旧 token 无 `sid` 时回退为撤销该 client 的全部会话。**不再清除主站登录态**（主站 Cookie 与主站 refresh token 保持不变）。需要全站退出时，应引导用户到官网 `/logout` 确认页由用户显式确认（快速通道不满足条件时也会自动回落到该确认页）。

### 推荐 UI 模式

- **子站退出按钮默认做本站退出**，并附可选入口"同时退出所有平台"（跳转全局退出）。避免用户在某个子站点一次退出就把手机/其他电脑的会话全部踢掉。
- **官网账户中心**提供全局退出与单设备强制下线入口。

### Backchannel Logout 的失效时效

- 配置了 `backchannelLogoutUri` 的 RP 会收到 `logout_token`（携带 `sub`，有活跃会话时携带 `sid`），应立即清除该用户的本地会话；投递失败会重试一次后进入补偿队列，由 cron 周期重投。
- 管理端批量级联操作（停用/删除 Client、批量终止会话）改为队列化投递：通知按用户写入补偿队列，响应返回后立即补投小批量，剩余积压由 cron 任务（每 15 分钟、每轮最多 200 条、并发 10）排空；队列同时保存目标 URI 快照，client 被删除后仍可投递。单次删除只入队一次。管理端按 sessionId 终止时仅撤销该 sid；按 userId/clientId 或全局终止才进行级联撤销。
- SDK 的 backchannel 接收端将表单请求体限制为 16 KiB，并对 Content-Length 与流式读取双重校验；超限返回 413。
- **SSO access token 的撤销感知 ≤ 30 秒**：服务端 `POST /api/oauth/introspect` 会实时按 `sid` 查会话状态（服务端不缓存结果，撤销立即反映）；子站侧（`@nihplod/sso-verify` / SDK middleware）默认把 introspection 结果缓存 30s（`introspectCacheTtl` 可调低），因此撤销后子站最长 30s 内停止接受该 token。
- **子站本地会话的失效取决于其 access token TTL**：只做本地 JWT 验签（不 introspect、不处理 backchannel）的子站，被撤销的 token 在其剩余 TTL 内仍会通过验签。需要即时感知撤销的子站应实现 backchannel logout 接收端点，或改用 Introspection 校验。

---

## OAuth 流程详解

```
 子项目 (SPA/Next.js)                    NIHPLOD SSO 中心
 ─────────────────                        ───────────────
 1. sso.login()
    生成 PKCE verifier + state
    302 → /api/oauth/authorize ──────→ 2. 检查用户登录状态
                                         3. 未登录 → 302 到 /login
                                         4. 用户登录
                                         5. 展示 consent 页
                                         6. 用户确认授权
    8. 302 → redirect_uri?code=xxx  ←── 7. 302 返回 auth code
    9. sso.handleCallback()
       校验 state
       用 code + verifier 换 token
       POST /api/oauth/token ─────────→ 10. 验证 code + PKCE
         ←── access_token +            11. 签发 token
             refresh_token + id_token
```

### OIDC Discovery

- 标准路径：`{issuer}/.well-known/openid-configuration`（第三方 OIDC 库填 issuer 即可自动发现）
- 兼容路径：`{issuer}/api/oauth/.well-known/openid-configuration`（内容完全一致，供存量接入继续使用）

---

## 安全最佳实践

### PKCE（强制启用）

SDK 与服务端均强制使用 PKCE S256。浏览器端 SPA（Public Client）不传 client_secret，
完全依赖 PKCE 防止授权码被截获。code_verifier 使用 `crypto.getRandomValues` 生成，
code_challenge 通过 SHA-256 哈希计算。回调时 SDK 自动完成 verifier 校验。

### State 参数（CSRF 防护）

每次登录请求自动生成 32 字节随机 state，回调时严格比对。开发者无需手动处理。

⚠️ 服务端对 state 有强制长度约束：**32–512 字符**（比 RFC 6749 更严格）。SDK 生成的 state 天然满足；若你自行实现授权请求而未使用 SDK，必须发送足够长度的 state，否则 `/api/oauth/authorize` 会回传 `invalid_request`。

### Token 存储策略

- **token 默认存储在 sessionStorage**（标签页级持久化）：登录回调的整页跳转和页面刷新后登录态保留，关闭标签页即自动清除，且不跨 Tab 共享，缩小了 XSS 窃取 refresh_token 的暴露面；SSR/隐私模式写入失败时降级为内存（此时刷新后需重新授权）
- **PKCE verifier / state / return_url 等临时数据存储在 sessionStorage**（按标签页隔离），因此授权跳转与回调必须在同一标签页完成
- 需要多 Tab 间同步 token 时，必须**显式**注入 localStorage 适配器（见下方"如何切换 Token 存储方式"）；⚠️ persist 到 localStorage 会让 refresh_token 明文落盘且长期保留，仅建议在 BFF/Confidential Client 场景使用
- Next.js（Middleware + Route Handler）方式将 token 存入 httpOnly Secure cookie，浏览器 JS 无法读取

### redirect_uri 规范

- 必须与注册时完全一致（精确匹配），包括协议、域名、端口、路径
- 生产环境仅允许 HTTPS；非生产环境的管理后台额外允许 `http://localhost`、`http://127.0.0.1`、`http://[::1]` 回调，供示例与本地联调使用
- 建议使用 `/api/auth/callback` 等专用路径

### Scope 最小权限

- `openid` — 仅返回用户 ID
- `profile` — 昵称、头像（`avatar` 始终为绝对 URL：未自定义时为默认头像；本地上传模式的相对路径也会补全为绝对地址。子项目可直接渲染，无需自行兜底）
- `phone` — 手机号（脱敏）
- `membership` — 会员等级（`membership_level`）、累计消费金额（`total_spent`，number，单位元）、积分兑礼率（`points_redeem_rate`）；同时是积分余额/流水、兑换与收货地址、消费补录等资源端点的准入 scope（**高敏感，授予前请评估**）
- `birthday` — 生日（ISO 8601 格式，未设置时为 `null`）
- `profile:write` — 允许子站调用 `PATCH /api/oauth/userinfo` 修改昵称、头像、生日、性别（写操作独立 scope，不随 `profile` 隐含）
- `security:manage` — 安全中心管理：撤销其他应用授权、强制下线设备、解绑第三方身份（**高敏感**）
- `phone:write` — 换绑手机号（需当前/新手机号短信验证，**高敏感**）
- `account:delete` — 提交/撤回账号注销申请（需短信验证，**高敏感**）
- `password:write` — 修改或设置登录密码（**高敏感**）

示例：商城项目 `"openid profile phone"`，论坛项目 `"openid profile"`。
需要账户中心/安全中心能力的项目按需追加 `security:manage phone:write account:delete password:write`，不要直接复用 `profile:write`。

> ⚠️ `profile` scope 的 userinfo 响应还包含 `gender`（未设置为 null）、`has_password`（是否已设置密码的布尔值）与 `account_created_at`（主站账号创建时间，UTC ISO 8601 字符串），`birthday` scope 返回 `birthday`。`/api/oauth/membership` 同时返回 `accountCreatedAt`，两者同源。

> ⚠️ userinfo 会同时返回两个手机号 claim：OIDC 标准的 `phone_number` 与兼容保留的 `phone`（两者内容一致，均**脱敏**，如 `138****8000`）。新接入的子项目请使用 `phone_number`；无法通过 SSO 获取明文手机号。id_token 中的手机号 claim 仍为 `phone`。

### DPoP 资源请求

Token 端点返回 `token_type: "DPoP"` 时，资源请求必须使用 `Authorization: DPoP <access_token>`，并同时携带符合 RFC 9449 的 `DPoP` proof；不能继续使用 Bearer scheme。普通 token 仍使用 `Authorization: Bearer <access_token>`。跨域浏览器客户端可从响应暴露的 `DPoP-Nonce` / `WWW-Authenticate` 头读取服务端挑战。

### Token 刷新

- access_token 默认有效期 8 小时（可在管理后台按 client 调整；高敏感项目建议设为 900 秒）
- SDK 自动在过期前刷新（`SsoClient` 提前 10 秒，`SsoProvider` 默认提前 60 秒）
- 刷新使用互斥锁防止并发
- refresh_token 采用原子轮换（旧 token 立即作废）
- **Refresh Token 所有权校验**：OAuth 场景下 refresh token 会携带 `client_id` 与 `scope` 声明，
  `/api/oauth/token` 在 refresh 流程中严格校验 token 归属的 client 与请求方一致，
  防止子项目 A 的 refresh token 被拿到子项目 B 使用

### ID Token 验证

SDK 在 `handleCallback` 与 Next.js 回调 handler 中会自动验证 ID Token（`iss / aud / exp / sub`、签名、`at_hash`）：

- ID Token **必须使用 RS256 签名**。SDK 通过 `/api/oauth/jwks` 拉取公钥完成签名验证。
- **SDK 一律拒绝 HS256 签名的 ID Token**（对称密钥无法安全分发给 Public Client / BFF，
  拒绝时抛出 `id_token_hs256_unsupported` 错误）。因此主站**必须**配置 RS256 密钥对，
  否则所有子项目回调都会失败。

主站生成 RS256 密钥：

```bash
npm run generate:oauth-rs256-keys
```

脚本会直接输出 `\n` 转义的单行 `.env` 格式，将 `JWT_ID_TOKEN_PRIVATE_KEY` / `JWT_ID_TOKEN_PUBLIC_KEY`
（以及同时生成的 access_token / logout_token 密钥对）写入 `.env.local` 后重启应用即可生效。

### 授权错误回传

当 `/api/oauth/authorize` 已经识别出合法的 `client_id` + `redirect_uri`，
但其他参数（scope、PKCE、state、response_type 等）校验失败时，
SSO 中心不会直接返回 JSON 400，而是按 OAuth 2.0 规范 302 重定向到 `redirect_uri?error=...&error_description=...&state=...`。
子项目回调处理必须同时检查 `code` 和 `error` 参数。

### 会话失效错误码（内部刷新 / OAuth 刷新）

主站内部刷新（`POST /api/auth/refresh`，浏览器 Cookie 会话）失败时返回 401，`error.code` 取值：

| code | 含义 | 建议处理 |
| --- | --- | --- |
| `TOKEN_REVOKED` | 会话被撤销/过期/顺序重用 | 重新登录 |
| `DEVICE_LIMIT_EXCEEDED` | 登录设备数超限，本设备被自动下线（403/401 中带专属文案） | 提示原因后重新登录；官网登录页会自动展示该原因 |
| `MISSING_REFRESH_TOKEN` / `INVALID_TOKEN` | 缺少或无效 refresh_token | 重新登录 |
| `ACCOUNT_DISABLED` | 账号被禁用/冻结 | 提示联系客服 |
| `RATE_LIMITED` | 刷新过于频繁 | 稍后重试（可恢复，不应立即登出） |

OAuth 侧（`POST /api/oauth/token` 的 `refresh_token` grant）为协议兼容统一返回 `invalid_grant`，不细分上述原因；`@nihplod/sso-sdk` 会映射为 `session_expired` 并清空本地 token。网络异常/5xx/429 等可恢复失败不会清空登录态（SDK/主站均有重试容错）。

### 登录页取消（返回）行为

用户在 SSO 登录页点击"返回"按钮时，SSO 中心会取消本次授权（而非回主站首页或死循环重定向）：
`GET /api/oauth/cancel` 校验 `client_id` / `redirect_uri` 归属后，302 回传
`redirect_uri?error=access_denied&error_description=用户取消了登录&state=...&iss=...`（弹窗登录额外透传 `popup_nonce`）。
子项目 `handleCallback` 会解析 `error` 参数并抛错，回调页可展示"已取消登录"。
因此子项目无需为登录页返回按钮做特殊处理，但应保证回调页对 `error` 分支有友好提示。

### 弹窗登录（Popup）

SPA 场景可使用 `sso.loginPopup()` 在小窗口中完成登录，主页面不丢失状态（适合表单填写中途登录等场景）：

```typescript
try {
  const tokenData = await sso.loginPopup({ returnUrl: "/dashboard" });
} catch (err) {
  if (err instanceof SsoError && err.code === "popup_blocked") {
    await sso.login("/dashboard"); // 弹窗被拦截，回退到整页跳转
  }
}
```

约束：

- 回调路由必须渲染 `<CallbackPage />`（`@nihplod/sso-sdk/react`）：它检测 `window.opener` 并通过 postMessage 把回调 URL 回传主窗口，由主窗口完成 token 交换；
- 回调页与主页面必须同 origin（postMessage 会校验来源 origin 与一次性 `popup_nonce`，伪造消息会被丢弃）；
- 移动浏览器 / 严格弹窗策略下建议始终准备 `popup_blocked` 回退路径；用户拒绝、取消及授权参数错误也会回传 `popup_nonce` 并关闭弹窗。流程整体超过 5 分钟会抛出 `popup_timeout`，调用方应提供重试入口。

### 嵌入（iframe）限制

SSO 中心的登录、授权确认等页面带有 CSP `frame-ancestors 'self'`，**禁止被跨站 iframe 嵌入**（防点击劫持）。
不要用 iframe 嵌入 SSO 登录页实现"页内登录"——浏览器会直接拒绝渲染。
需要不打断当前页面上下文的场景请使用上述 popup 方式。

---

## Cookie 策略

### Session 共享

SSO 中心使用 `__Host-user_token` Cookie 维持用户登录状态：

| 属性 | 值 | 说明 |
|------|-----|------|
| `HttpOnly` | `true` | JS 不可读取 |
| `Secure` | `true` | 仅 HTTPS |
| `SameSite` | `Lax` | 顶级导航自动携带 |
| `Path` | `/` | 全站可用 |
| `__Host-` 前缀 | 是 | 强制 Secure + Path=/ |

子域名间（如 `smart.nihplod.cn`→`nihplod.cn`）的顶级导航会携带 Cookie，用户无需重复登录。

## 跨域（CORS）

Token/UserInfo/Introspect 端点白名单由已注册 `redirectUris` 自动推导（提取 origin）。子项目 origin 需与任一 `redirectUri` 的 origin 匹配。新增 Client 后最多 10 秒生效。

---

## 账户状态变更 Webhook

管理员在 SSO 中心封禁/解冻/删除用户时，会向运维配置的 Webhook URL 列表（`SSO_STATUS_CHANGE_WEBHOOK_URLS`，逗号分隔）推送 `account_status_change` 事件：

```json
{
  "event": "account_status_change",
  "sub": "<userId>",
  "old_status": "ACTIVE",
  "new_status": "BANNED",
  "source": "admin",
  "timestamp": "2026-08-17T08:00:00.000Z"
}
```

`new_status` 取值：`ACTIVE`（解冻）、`SUSPENDED`（临时冻结）、`BANNED`（封禁）、`deleted`（删除，历史兼容小写）。`old_status` 同样使用前三种大写枚举或 `deleted`。接收方必须按上述大小写精确校验。

### 签名验证

每个请求携带签名头（配置了 `SSO_WEBHOOK_SECRET` 时）：

```
X-Webhook-Signature: t=<unix秒时间戳>,v1=<HMAC-SHA256 hex>
```

签名串为 `<t>.<原始请求体>`（注意是 body 原文，不要先反序列化再重新 stringify），密钥为运维侧配置的 `SSO_WEBHOOK_SECRET`。

验证步骤：

1. 读取原始请求体（raw body）与 `X-Webhook-Signature` 头；
2. 解析头中的 `t` 与 `v1`；`t` 与当前时间相差超过 5 分钟应拒绝（防重放）；
3. 用共享密钥对 `${t}.${rawBody}` 计算 HMAC-SHA256（hex），与 `v1` 做常量时间比较。

Node.js 示例：

```js
const crypto = require("crypto");

function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  const params = Object.fromEntries(
    signatureHeader.split(",").map((kv) => kv.split("=", 2))
  );
  const t = Number(params.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${t}.${rawBody}`)
    .digest("hex");
  const actual = params.v1 || "";
  return (
    expected.length === actual.length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
  );
}
```

---

## 用户资料变更 Webhook（profile_update）

用户在 SSO 中心修改昵称/头像/生日后，主站会向**该用户已授权且配置了 `webhookUri`** 的每个 Client 推送 `profile_update` 事件，子项目可据此失效本地用户缓存，不必轮询 userinfo。

- **配置**：管理员在 `/admin/oauth-clients` 创建/编辑 Client 时填写 `webhookUri`（要求 HTTPS 公网地址，与 redirect_uri 同源的 SSRF 校验）。
- **投递方式**：`POST {webhookUri}`，`Content-Type: application/json`，body 为 `{ "event_token": "<jwt>" }`。
- **触发条件**：资料（昵称/头像/生日）发生实际变更，或累计消费/会员等级发生变化（消费入账唯一收口 `applyExternalSpentSync`，商城同步/消费补录/批量导入均会触发）时推送；fire-and-forget，不阻塞主站响应。
- **重试**：同步失败重试 1 次后落入补偿队列，由 cron 每 15 分钟指数退避重投，超过 10 次丢弃。重投携带落库时的资料快照，**子项目应以 userinfo 拉取的最新数据为准**。

### event_token 验签

`event_token` 为 RS256 签名的 JWT（与 backchannel logout token 同一套密钥，可用 `/api/oauth/jwks` 公钥验签），payload：

```json
{
  "type": "profile_event",
  "sub": "<userId>",
  "aud": "<clientId>",
  "jti": "...",
  "iat": 1724000000,
  "exp": 1724000300,
  "events": { "https://nihplod.cn/event/profile_update": {} },
  "profile": { "nickname": "...", "avatar": "...", "birthday": "..." },
  "membership": { "level": "SILVER", "totalSpent": 2500 }
}
```

验签要点：校验签名、`type === "profile_event"`、`aud` 等于本 Client 的 clientId、`exp` 未过期；`events` 中须含 `https://nihplod.cn/event/profile_update`；`jti` 建议做短期防重放去重。`profile` 仅含昵称/头像/生日，**不含手机号**。

`membership` 为**可选字段**，仅在消费额/会员等级变化触发的推送中携带（纯资料变更的推送不含此字段）：`level` 为会员等级枚举（`REGULAR`/`SILVER`/`GOLD`/`DIAMOND`），`totalSpent` 为累计消费金额（number，单位元）。注意等级不变但 `totalSpent` 变化时也会推送——按消费额阶梯计算配额的子站（如测肤次数"每满 ¥1,000 加 20 次"）应以 `totalSpent` 为准实时更新，而非仅在等级变化时刷新。

---

## 消费额/等级/积分同步（商城对接）

官网是消费额/等级/积分权威账本。商城侧的消费额变动通过签名内部 API 上报入账，官网联动更新等级（四档）与积分（消费 1 元 = 1 分，所有等级均累积；兑礼仅银卡及以上）。鉴权方式与其他 `/api/v1/internal/*` 端点一致（`INTERNAL_API_KEYS` 中 `project=mall` 的 key/secret）。

**secret 轮换宽限（2026-09 新增）**：官网 `INTERNAL_API_KEYS` 条目可带可选 `previousSecrets`（上一代 secret 数组），轮换窗口期内新旧 secret 的签名均可通过验签；子站只保存当前 key/secret，无需配置该字段。轮换步骤见 `docs/sso-deployment.md` §2.4。

**签名格式（query 绑定，2026-09 新增）**：

- 新格式（推荐，防 query 篡改）：`HMAC-SHA256(secret, "METHOD|path|canonicalQuery|timestamp|nonce|bodyHash")`
  - `canonicalQuery`：解析 query 后按 **key/value 码点排序**（禁止 localeCompare），再对 key/value 分别 `encodeURIComponent` 后以 `k=v&...` 拼接（无 query 时为空串）。参考实现：
    ```ts
    function canonicalizeQuery(search: string): string {
      const params = new URLSearchParams(search.replace(/^\?/, ""));
      const pairs = [...params.entries()];
      pairs.sort((a, b) =>
        a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] !== b[1] ? (a[1] < b[1] ? -1 : 1) : 0
      );
      return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    }
    ```
  - 主站入站默认只接受新格式；仅兼容未升级子站时临时设置 `INTERNAL_API_ALLOW_LEGACY_SIGNATURE=true` 接受旧格式（`METHOD|path|timestamp|nonce|bodyHash`）。子站全部升级后必须移除该开关或设为 `false`；
  - 主站出站（调用 advisor）默认签绑定 query 的新格式；advisor 尚未升级时才临时设置 `INTERNAL_API_SIGN_QUERY=false` 回退旧格式。
  - ⚠️ 旧格式不绑定 query，`GET /api/v1/internal/points/balance?userId=...`（旧参数 `?phone=...` 同）的 query 可被篡改（需先窃取请求头），不得长期启用兼容开关。

各内部端点在验签通过后还会比对密钥的 `project` 白名单，不匹配返回 403（`FORBIDDEN_PROJECT`）：

| 端点 | 允许的 project |
| --- | --- |
| `POST /api/v1/internal/points/sync`（消费额同步） | `mall` |
| `POST /api/v1/internal/points/redeem`（积分兑礼扣减） | `mall` |
| `POST /api/v1/internal/points/refund`（兑换撤销退分） | `mall` |
| `GET /api/v1/internal/points/balance`（余额/兑礼率查询） | `mall`、`advisor` |
| `POST /api/v1/internal/points/grant`（活动积分发放） | `advisor` |
| `POST /api/v1/internal/user/status`（用户状态同步） | `advisor`、`mall` |
| `POST /api/v1/internal/wechat/exchange`（微信授权兑换） | `advisor`、`mall` |
| `POST /api/v1/internal/wechat/send-template`（微信模板消息） | `advisor` |

### 微信跨域登录 exchange token 传输（子站）

主站微信回调后重定向到子站并携带短期 `wechat_exchange_token`；成功登录/绑定后一次性作废：

- 默认使用 fragment：`#wechat_exchange_token=...`。子站从 `location.hash` 读取后立即 `history.replaceState` 清除。fragment 不随请求发送、不进服务器日志与 Referer，可显著降低凭证泄漏面；
- 仅兼容未改造子站时才设置 `WECHAT_EXCHANGE_TOKEN_TRANSPORT=query`，此时使用 `?wechat_auth=success|binding_required&wechat_exchange_token=...`；
- 自动登录场景（`wechat_auth=success`）token TTL 已缩短为 2 分钟（`WECHAT_EXCHANGE_SUCCESS_TTL` 可调，该 token 会在子站落地页立即被兑换）；需要用户填写绑定表单的场景保留 10 分钟；
- 子站读取后应尽快调用 `POST /api/v1/internal/wechat/exchange` 兑换，且不得把该 token 写入日志/埋点/统计。若首次返回 `bindingRequired: true`，可在原 TTL 内携带同一 token 继续提交手机号和验证码；该探测及业务失败会释放一次性占用，登录/绑定成功后不可再次使用。

### 会员等级（四档，2026-09 起）

| 枚举值 | 等级 | 门槛 |
| --- | --- | --- |
| `REGULAR` | 普通会员 | 完成注册 |
| `SILVER` | 银卡会员 | 累计消费 ≥ ¥1,000 |
| `GOLD` | 金卡会员 | 累计消费 ≥ ¥5,000 |
| `DIAMOND` | 钻石卡会员 | 累计消费 ≥ ¥10,000 |

等级无固定到期日、按累计净消费实时重算（退款可降级）；权益跟随当前等级，肌肤档案按隐私政策留存（完整报告最近 10 份且最长 365 天，更早报告脱敏统计摘要最长 3 年）。OAuth `membership` scope 下发的 `membership_level` claim 为以上枚举值；同一 scope 同时下发 `total_spent`（number，累计消费金额，单位元），子站可直接据此计算按消费额阶梯变化的权益配额（如测肤次数），无需另行对接消费额接口。

### 上报消费额变动

`POST /api/v1/internal/points/sync`（路径保留，仅同步消费额 + 积分联动）

```json
{
  "userId": "cm1234567890abcdef",
  "spentDelta": 150,
  "reference": "mall-order-N20260823001",
  "note": "商城订单消费"
}
```

- `userId` 与 `phone` 二选一（必须且只能提供一个）：
  - `userId`（推荐）：官网 `User.id`，即 SSO `sub`。对全部账号稳定有效——微信占位手机号（`wx_` 前缀）账号、用户换绑手机号后均不变，建议商城持久化 userId 作为对账主键。
  - `phone`（兼容保留）：中国手机号（`^1[3-9]\d{9}$`，与官网注册手机号一致）。仅真实手机号账号可用；用户换绑后旧号即失联，微信占位号账号无法使用。
- `spentDelta`：可选，消费额变动（元，整数，默认 0，正加负减，如退款传负值），用于官网侧会员等级重算。
- `reference`：商城侧唯一单据号，幂等键。重复上报不重复入账，返回 `duplicated: true`。
- `note`：可选，备注。
- **积分联动**：正向变动按 1:1 发放积分（立即到账、无冻结期，6 个月过期）；负向变动冲正积分（直接冲可用余额，可用可负）。所有等级均发放积分（含普通档）；兑礼为银卡及以上权益，普通档仅累积不可兑礼（`redeemRate` 为 null）。

成功响应（`userId` 为定位到的官网用户 ID，建议商城缓存以建立本地账号 → userId 映射；`totalSpent`/`membershipLevel` 为入账后的官网权威值，商城应以此对齐本地展示）：

```json
{
  "success": true,
  "data": {
    "userId": "cm1234567890abcdef",
    "totalSpent": 5200,
    "membershipLevel": "GOLD"
  }
}
```

### 积分兑礼扣减（商城兑换调用）

`POST /api/v1/internal/points/redeem`

```json
{
  "userId": "cm1234567890abcdef",
  "points": 300,
  "reference": "mall-redeem-R20260903001",
  "note": "兑换面霜小样"
}
```

- `userId` 与 `phone` 二选一（必须且只能提供一个），语义同「上报消费额变动」（userId 推荐，换绑/微信占位号账号稳定）。
- `points`：本次扣减积分数量（正整数）。**兑礼率折算在商城侧完成**：礼品所需积分 = 商品价值 ÷ 用户当前兑礼率（普通不参与 / 银 1:1 / 金 1:1.3 / 钻 1:1.5，兑礼率可通过 balance 查询或 userinfo 的 `points_redeem_rate` 获取），向下取整后调用本接口。
- `reference`：商城侧兑换单号，幂等键。重复调用不重复扣减，返回 `duplicated: true`。
- 响应：`{ success: true, data: { userId, available, spent, redeemRate, membershipLevel } }`；积分不足返回 400 `INSUFFICIENT`（附当前可用余额）。若事务提交前会员等级发生变化，返回 409 `LEVEL_CHANGED`（附最新 `membershipLevel` / `redeemRate`），商城应重新折算后重试。
- **库存**：官网 `Product.redeemStock` 只约束官网积分商城兑换；内部兑换接口不接收商品 ID，不会扣减官网库存，商城侧兑换库存需由商城自行维护。

### 积分兑换撤销退分（商城取消兑换调用）

`POST /api/v1/internal/points/refund`

```json
{
  "userId": "cm1234567890abcdef",
  "reference": "mall-redeem-R20260903001",
  "note": "用户取消兑换 / 缺货"
}
```

- `reference`：必须是原 `/points/redeem` 使用的同一个兑换单号；接口只支持**整单全额退回**，金额由原 `REDEEM` 流水反推，商城无需传 `points`。
- 原兑换流水不存在或不是扣减流水时返回 404 `REDEMPTION_NOT_FOUND`，避免无源退分。
- 幂等：退分流水固定为 `redeem-refund:{reference}`，重复上报返回 `duplicated: true`，不会重复退分。
- 退回积分立即到账、6 个月后过期，流水类型 `REDEEM_REFUND`，可在用户账单中显示为“兑换撤销退分”。
- 响应：`{ success: true, data: { userId, refunded, available } }`。

> OAuth 兑礼及兑换售后/确认收货（`/api/oauth/points/redeem` 等）采用默认拒绝策略。必须在 `OAUTH_POINTS_REDEEM_ALLOWED_CLIENTS=wechat-mp-points,wechat-mp-skin,...` 中显式配置允许操作的 Client；留空时所有 OAuth Client 均返回 403。`membership` scope 与 Client 白名单必须同时满足。兑换记录/物流等履约 PII 需 `OAUTH_MALL_PII_ALLOWED_CLIENTS`，消费补录（列表/提交/凭证）需 `OAUTH_SPENT_PII_ALLOWED_CLIENTS`，测肤小程序内嵌对应功能时也需加入 `wechat-mp-skin`；收货地址需 `OAUTH_ADDRESS_ALLOWED_CLIENTS` 包含 `wechat-mp-skin`。

### 积分查询（商城侧，签名内部 API）

`GET /api/v1/internal/points/balance?userId=cm1234567890abcdef`（推荐）或 `?phone=13800138000`（兼容；HMAC 签名，GET 无请求体时 bodyHash 为空串的 SHA-256）

响应：

```json
{
  "success": true,
  "data": {
    "userId": "cm1234567890abcdef",
    "available": 800,
    "frozen": 0,
    "nextReleaseAt": null,
    "redeemRate": 1.3,
    "membershipLevel": "GOLD"
  }
}
```

- `userId` 与 `phone` 二选一（必须且只能提供一个），语义同「上报消费额变动」。
- `available`：可用积分（可为负：退款超兑债务，新积分入账先行抵债）。
- `frozen` / `nextReleaseAt`：已废弃的兼容字段——现行积分发放即到账（无冻结期），两者恒为 `0` / `null`，新接入方可忽略。
- `redeemRate`：当前等级兑礼率（普通档为 `null`）。
- 商城兑换折算公式：需扣积分 = ⌊商品价值 ÷ redeemRate⌋。

此外 OAuth `membership` scope 的 userinfo 响应同时下发 `points_redeem_rate` 与 `total_spent`（均与 `membership_level` 同源；`total_spent` 为累计消费金额，单位元），商城无需硬编码等级→兑礼率映射。

### 积分查询（用户端）

`GET /api/user/points`（用户登录态）：返回 `{ available, frozen, nextReleaseAt, recent[] }`，available 可为负（退款超兑债务，新积分入账先行抵债）；`frozen`/`nextReleaseAt` 为已废弃兼容字段（无冻结期，恒 0/null）。

### 积分商城 / 消费补录 / 收货地址（OAuth 资源端点）

子项目（如测肤站 advisor）可将积分商城、消费补录与收货地址簿**原生接入**（无需 iframe 嵌入官网页面）；数据操作与主站会话路由共用同一实现，契约完全一致。

积分商城与地址簿：

| 方法 | 端点 | 说明 |
| --- | --- | --- |
| GET | `/api/oauth/points` | 积分余额（含物化过期处理）、`expiringSoon` 30 天内**最早到期批次**（按可用余额封顶）与最近 20 条流水（`frozen`/`nextReleaseAt` 为废弃兼容字段） |
| GET | `/api/oauth/points/ledger?offset=` | 近一年积分流水（offset 分页每页 20 条，含业务流水号 `reference`） |
| GET | `/api/oauth/points/rules` | 积分获取比例、有效期、等级门槛、兑礼率、生日积分（全站统一规则） |
| GET | `/api/oauth/points/gifts` | 可兑换礼品（按当前等级兑礼率折算所需积分 + 产品详情 + `stock` 库存） |
| POST | `/api/oauth/points/redeem` | 兑换礼品，body `{ productId, addressId, requestId, expectedPoints? }`（requestId 永久幂等，不重复扣分；expectedPoints 用于检测价格/等级变化） |
| GET | `/api/oauth/points/redemptions?offset=10` | 我的兑换记录（offset 分页，每页 10 条；含 `productId`、售后/退款字段） |
| GET | `/api/oauth/points/redemptions/{id}` | 兑换详情（状态、售后、退货、退款、状态事件；客户端应优先使用） |
| GET | `/api/oauth/points/redemptions/{id}/tracking` | 兑换物流轨迹（未录运单号 400 `NO_WAYBILL`；丰桥未配置 `supported=false`） |
| GET/POST | `/api/oauth/addresses` | 收货地址列表 / 新增（第一条自动默认，上限 20 条） |
| PATCH（兼容 PUT）/DELETE | `/api/oauth/addresses/{id}` | 编辑 / 删除地址（删除或取消默认后自动顺延一条默认） |

礼品 `detail` 额外包含 `origin`（服务端按“空则法国”兜底，客户端可保留同一兜底）与 `purchaseLinks[].jump`（固定四类渠道：天猫国际/小红书/抖音/微信小店；短链优先，其次 appId+path，最后复制网页链接；`jump` 为权威字段）。礼品另返回 `stock`（null=不限，0=已兑完），`affordable` 不包含库存/限购判断。

消费补录（凭证含个人信息，私有 bucket 优先存储）：

| 方法 | 端点 | 说明 |
| --- | --- | --- |
| GET/POST | `/api/oauth/spent-adjustments` | 我的补录申请列表（`applications` + `pendingCount` + `canSubmit` + `maxPending`）/ 提交申请（渠道 + 订单号必填；待审上限 2 条；订单号唯一） |
| POST | `/api/oauth/spent-adjustments/upload` | 凭证图片上传（multipart 字段名 `file`，仅图片 ≤10MB，返回 `{ url, private }`，`url` 为私有存储 key） |
| GET | `/api/oauth/spent-adjustments/image?key=` | 本人凭证图片（私有 OSS 返回 302 短时签名地址；本地私有存储直接返回 200 图片流） |

统一约定：

- **鉴权**：`Authorization: Bearer <access_token>`，要求 scope 含 `membership`；仅限用户身份（M2M / client_credentials token 一律拒绝），账户非 ACTIVE 返回 403 `account_disabled`。
- **响应契约**：成功 `{ success: true, data }`，失败 `{ success: false, error: { code, message } }`；越权访问他人记录统一 404，不泄露存在性。
- **积分口径**：兑换按服务端当前等级兑礼率折算并幂等；普通档不可兑礼（403 `NOT_ELIGIBLE`）。地址快照随兑换记录入库，事后修改地址簿不影响历史订单。

### 官网用户面板兑换（2026-09 起）

官网用户中心「会员中心」内置积分兑换板块：**兑换产品复用产品库数据**——管理端在「积分兑换」页面（`/admin/point-gifts`）将产品库中的已发布产品标记为「积分可兑」（`Product.pointRedeemable`），该产品即出现在用户面板兑换板块；用户实际扣分 = ⌊产品参考价格 ÷ 当前兑礼率⌋，兑换成功生成兑换记录（`PointRedemption`，PENDING → 管理端「标记履约」）。商城侧如已有自己的兑礼入口，继续走 `POST /api/v1/internal/points/redeem` 扣分即可，两处共享同一积分账本与幂等约束。

### 生日积分

官网每日 cron 扫描当天生日的有效用户，按**生日当天当前等级**发放生日积分（银 50 / 金 100 / 钻 200，普通不发放），每年一次（`lastBirthdayRewardYear` 幂等），6 个月过期。生日首次设置后锁定，修改需人工客服，商城侧无需处理。

> 打卡积分只发放**当天（UTC+8）**的首条手动打卡；补录历史日期仅保存日记、不发积分（内部 `points/grant` 也会拒绝非当天日期）。退款/消费额下降使积分变为负数时，未履约兑换会在管理端履约前被拦截，需先人工调整积分或取消兑换。

### 错误码

| HTTP | code | 说明 |
| --- | --- | --- |
| 401 | `MISSING_AUTH` / `INVALID_TIMESTAMP` / `REPLAY_ATTACK` / `UNAUTHORIZED` | 鉴权失败（缺头 / 时间戳超 ±5 分钟 / nonce 重放 / 签名错误） |
| 400 | `INVALID_JSON` / `INVALID_PARAMS` | 请求体或参数校验失败 |
| 404 | `USER_NOT_FOUND` | userId/手机号在官网不存在（用户尚未在官网注册/绑定；换绑手机号后请改用 userId 定位） |
| 429 | `RATE_LIMITED` | 触发 IP 限流 |
| 500 | `INTERNAL_ERROR` | 服务器内部错误（可重试，`reference` 幂等保证重试安全） |

---

## 小程序「关联官网账户」发码

小程序内「关联官网账户」入口的短信验证码通过官网公开端点 `POST /api/auth/send-code` 发送，`type` 使用专用值 `bind`：

```json
{ "phone": "13800138000", "type": "bind" }
```

- **用途**：微信身份 ↔ 手机号账户绑定流程发码；验证码核销在 `POST /api/auth/wechat/bind`（短信通道，body 携带 `bindToken + phone + code`；官网绑定页通过 Cookie 携带 `bindToken`）。
- **CSRF 豁免**：小程序无 Cookie，无法完成双提交校验，故 `type=bind` 在无 Origin/Referer 时豁免 CSRF（其余 `type` 仍强制校验；携带 Origin 的浏览器请求照常校验）。安全性由短信验证码本身 + 限流保证，与 `/api/auth/wechat/bind` 对 `bindToken` 通道的豁免逻辑同理。
- **真实发码准入（防枚举）**：满足以下任一凭证时，已注册与未注册手机号均真实发码，保证绑定可用：
  1. 有效 `bindToken`（官网绑定页 Cookie 或小程序 body 字段 `bindToken`）；
  2. 有效 Bearer 用户 token，且目标手机号即 token 所有者本人（子站 BFF/小程序代理发码）。
  无凭证时：未注册手机号返回与真实发送完全相同的成功响应（`{ success: true, data: { expiresIn: 300 } }`）但不发码、不入库，且响应耗时与真实短信通道同量级；已注册手机号维持历史行为（真实发码）。避免匿名者借用该通道枚举官网注册用户。
- **限流不变**：60 秒发送间隔、每小时最多 5 次、IP 级限流对 `type=bind` 照常生效；频控按 `phone + type` 维度独立计数，不影响 login/register/reset 通道。
- **验证码语义**：`SmsCode.type = "bind"`，有效期 5 分钟；绑定校验同时兼容 `register` 与 `bind` 两种类型（取最新未使用记录），历史数据与旧客户端不受影响。

---

## 微信小程序接入（独立小程序）

官网支持多个微信小程序共用同一账号体系与积分账本（如 `wechat-mp-skin` 测肤小程序、`wechat-mp-points` 积分小程序）。小程序**直连官网 OAuth 端点**即可完成登录、手机号绑定与积分商城全部功能，无需自建后端。

外部身份以 `(provider, identityNamespace, subjectId)` 唯一标识；小程序的 `identityNamespace` 固定为 `clientId`，因此不同 AppID 下即使出现相同 OpenID 也不会串号。存量数据由 `20261201000000_external_identity_namespace` 迁移按 metadata 中的 `mpClientId` 回填。

### 前置条件（微信平台侧）

1. 新小程序完成注册与类目审核（「积分兑换」类目资质请提前确认）；
2. **绑定同一微信开放平台账号**——UnionID 聚合的前提，官网/其它小程序的老用户可直接静默登录；未绑定时首次登录会要求手机号绑定（账号仍会正确合并）。绑定入口：微信开发者平台 → 我的业务 → 开放平台 → 绑定关系 → 小程序（注意不是「小程序 → 绑定关系 → 开放平台」）；绑定生效后用户需在小程序重新登录一次，服务端会自动回填历史空值；
3. 配置 request 合法域名：官网 API 域名（如 `https://nihplod.cn`）；
4. 一键手机号（`getPhoneNumber`）需非个人主体，并在「用户隐私保护指引」中声明收集手机号与收货地址。

### 官网侧配置

1. SSO 后台创建 **public** OAuth Client，基础 scopes 为 `openid profile phone membership profile:write birthday`（`membership` 为积分/地址端点必需；`profile:write`/`birthday` 供资料编辑；未配置的 scope 会在登录签发时被交集剔除）；
   - 注意：管理端创建时 **clientId 为随机生成且不可编辑**，创建后需在数据库改为约定值 `wechat-mp-points`（小程序登录与凭证分发均按 clientId 精确匹配）：
   ```sql
   UPDATE "OAuthClient"
   SET "clientId" = 'wechat-mp-points', "accessTokenTtlSeconds" = 900
   WHERE "clientId" = '<管理端生成的 ID>';
   ```
   （新建 client 尚无任何会话/授权/refresh token 引用，改名无副作用；TTL 也可在管理端编辑页调整）
   - 后台强制要求至少一个 `https://` 公网回调地址（redirectUris）：小程序不经过授权码回调流程，填一个占位地址即可（如 `https://nihplod.cn/mp/callback`）；
   - 建议 `accessTokenTtlSeconds` 设为 **900**：子项目本地 JWKS 验签不感知会话撤销，短 TTL 可把撤销延迟压到分钟级（小程序端已自动静默刷新，无感）；
2. 环境变量 `MINIPROGRAM_CLIENTS` 登记该 clientId 的微信 AppID/AppSecret（修改后需重启官网）；未配置旧变量回退仅对缺省客户端 `wechat-mp-skin` 生效。高危能力默认不签发，确需账户/安全中心时，必须同时在后台 Client.scopes 和该条目的 `oauthScopes` 中显式开放，例如 `"oauthScopes":["security:manage","phone:write","account:delete","password:write"]`；只配置后台或只配置 env 都不会下发。升级前已依赖这些能力的客户端，发布时必须同步补齐 `oauthScopes`；
3. 发布前运行 `npm run check:sso-config` 校验（非法或不支持的 scope、非法凭证条目会 FAIL）。

### 登录（wx.login → 双 Token）

`POST /api/auth/wechat/miniprogram-login`

```json
{
  "code": "<wx.login 的 code>",
  "phoneCode": "<可选：getPhoneNumber 回调 detail.code>",
  "clientId": "wechat-mp-points"
}
```

- `clientId`：来源小程序（可选，缺省 `wechat-mp-skin`）；未配置的 clientId 返回 400 `UNKNOWN_CLIENT`。
- `phoneCode` 携带时一步完成「登录 + 手机号绑定」（推荐引导用户点击 getPhoneNumber 按钮）。

三类响应（统一 `{ success, data }` / `{ success: false, error: { code, message } }`）：

1. **直接登录**：`data: { needBinding: false, accessToken, refreshToken, expiresIn, user }`
   - `accessToken` 为 RS256（`aud=clientId`，有效期随 OAuthClient 配置，建议小程序 client 设 900s，见「官网侧配置」），可直接调用下方资源端点；
   - 刷新：`POST /api/oauth/token`，`grant_type=refresh_token` + `client_id` + `refresh_token`（public client 免 secret，30 天有效）。
2. **需绑定**：`data: { needBinding: true, bindToken }`（微信占位号或未关联的老账号）
   - 一键：`POST /api/auth/wechat/bind`，body `{ bindToken, phoneCode }`；
   - 短信：`POST /api/auth/send-code`（`type: "bind"`；子站 BFF 代理发码需携带用户 Bearer token）→ `POST /api/auth/wechat/bind`，body `{ bindToken, phone, code, allowAutoPassword: true }`（短信通道无 wxVerifiedPhone，不传 `allowAutoPassword` 会返回 `PASSWORD_REQUIRED`）；
   - bindToken 有效期 1 小时；`send-code type=bind` 对无效 bindToken 可能返回假成功，客户端应在临近过期时主动刷新；
   - 绑定成功时在 body 返回内部 HS256 `accessToken/refreshToken`（无 Cookie 环境专用通道）；小程序不能用于 OAuth 资源端点，应重新 `miniprogram-login` 换取 RS256 OAuth 双 Token。
3. **账号异常**：403 `ACCOUNT_DISABLED`。

### 可用的业务端点（`Authorization: Bearer <accessToken>`）

积分商城全套端点与子站 OAuth 接入共用（契约详见上文「积分商城 / 消费补录 / 收货地址」章节）：

| 方法 | 端点 | 说明 |
| --- | --- | --- |
| GET | `/api/oauth/points` | 积分余额（含物化过期处理）与最近 20 条流水 |
| GET | `/api/oauth/points/ledger?offset=` | 近一年积分流水（offset 分页每页 20 条，含业务流水号 `reference`） |
| GET | `/api/oauth/points/gifts` | 可兑换礼品（按等级兑礼率折算所需积分） |
| POST | `/api/oauth/points/redeem` | 兑换礼品（`requestId` 永久幂等；可传 `expectedPoints` 检测价格/等级变化） |
| GET | `/api/oauth/points/redemptions` | 兑换记录（offset 分页，含 `productId`） |
| GET | `/api/oauth/points/redemptions/{id}` | 兑换详情（状态/售后/事件） |
| GET | `/api/oauth/points/redemptions/{id}/tracking` | 顺丰物流轨迹 |
| GET | `/api/oauth/points/rules` | 积分规则（获取比例/有效期/等级/兑礼率） |
| GET/POST | `/api/oauth/addresses` | 收货地址簿 |
| PATCH（兼容 PUT）/DELETE | `/api/oauth/addresses/{id}` | 编辑 / 删除地址 |
| GET | `/api/oauth/userinfo` | 用户信息（membership scope 含会员等级/累计消费/兑礼率） |
| PATCH（兼容 PUT） | `/api/oauth/userinfo` | 资料编辑（昵称/头像/生日/性别；需 `profile:write`；生日首次设置后锁定） |
| POST | `/api/oauth/userinfo/avatar` | 头像上传（multipart 字段名 `file`，≤5MB，JPG/PNG/WebP；需 `profile:write`，返回绝对 URL 后经资料编辑接口写入） |
| GET | `/api/oauth/membership` | 会员等级/权益/升级进度（需 `membership`） |
| GET | `/api/oauth/skin-test-usage` | AI 测肤用量（已用/剩余/每日上限/今日测肤与打卡状态；来源测肤子站，未配置/超时/异常时 `usage: null`，调用方自行 fail-soft；需 `membership`） |
| GET | `/api/oauth/account/deletion` | 查询进行中的账号注销申请（无则 `request: null`；需 `profile`） |
| POST | `/api/oauth/account/deletion` | 提交账号注销申请（冷静期默认 7 天、可随时撤回、幂等；需 `account:delete`；不做密码校验，以微信身份 + 冷静期撤回为安全边界） |
| DELETE | `/api/oauth/account/deletion` | 撤回注销申请（需 `account:delete`；无进行中申请返回 409 `NO_PENDING_REQUEST`） |
| GET/DELETE | `/api/oauth/security/devices[/{id}]` | 安全中心 · 设备管理：活跃设备列表（脱敏 IP；OAuth 无 Cookie 场景优先把当前 client 最近活跃会话标记为当前）/ 强制下线（当前设备与当前小程序自身设备不可下线，写操作需 `security:manage`） |
| GET/DELETE | `/api/oauth/security/authorizations[/{clientId}]` | 安全中心 · 授权管理：已授权应用列表（`isCurrentClient` 标记当前小程序）/ 撤销授权（禁止撤销当前小程序自身，写操作需 `security:manage`） |
| GET/DELETE | `/api/oauth/security/identities[/{id}]` | 安全中心 · 账号绑定：第三方绑定列表（返回 `mpClientId`、`isCurrentLogin`、`canUnbind`）/ 解绑（需真实手机号与 `security:manage`；解绑小程序身份会同事务撤销该 client 的 OAuthSession、refresh token 和未兑换授权码，当前操作端也会失效） |
| GET | `/api/oauth/security/login-history` | 安全中心 · 登录历史（最近 50 条登录尝试，脱敏 IP） |

### 错误码

| HTTP | code | 说明 |
| --- | --- | --- |
| 400 | `UNKNOWN_CLIENT` | clientId 未在官网侧配置（MINIPROGRAM_CLIENTS 缺失或条目非法） |
| 400 | `INVALID_PARAMS` | 参数缺失或非法 |
| 401 | `WECHAT_AUTH_FAILED` | code2session 失败（code 无效/过期，需重新 wx.login） |
| 400 | `PHONE_CODE_FAILED` / `PHONE_INVALID` | 一键手机号换取失败 / 号码格式异常 |
| 400 | `PHONE_IN_USE` | 绑定目标手机号已被注册 |
| 403 | `ACCOUNT_DISABLED` | 账号封禁/冻结 |
| 403 | `insufficient_scope` | 资源端点 scope 不足（如资料编辑缺 `profile:write`） |
| 403 | `birthday_locked` | 生日已设置过（或已锁定），如需修改请联系客服 |
| 500 | `OAUTH_CLIENT_MISSING` | 官网后台未创建 public client 或 scopes 无交集（部署配置问题） |

### UnionID 排查与回填

- 现象：管理端「微信 UnionID」显示「未获取」，但「第三方平台绑定」中已有小程序身份。此时通常是 `code2session` 未返回 `unionid`（小程序未绑定微信开放平台，或绑定在用户首次登录之后才生效），并非绑定失败。
- 核对：确认各小程序绑定在同一微信开放平台账号；服务端在 `code2session` 未返回 `unionid` 时输出按 `clientId` 每小时节流的告警日志 `[MiniprogramLogin] code2session 未返回 unionid...`。
- 自动回填：平台绑定生效后，用户在小程序内重新登录（`POST /api/auth/wechat/miniprogram-login`）时，服务端回填 `User.wechatUnionId` 与 `ExternalIdentity.unionId`；若账户已有不同的 `wechatUnionId`，保留原值并记录冲突告警，不静默覆盖。
- 巡检（只读）：

  ```bash
  npm run check:unionid
  ```

  输出按 `provider + identityNamespace` 的 UnionID 缺失覆盖率，以及旧列为空、冲突、不可离线回填（旧列与身份行均为空）的账号清单；存在冲突或旧列不一致时退出码为 1。
- 旧列回填（仅处理 `User.wechatUnionId` 为空且微信身份恰有一个非空 UnionID 的账号）：

  ```bash
  npm run unionid:backfill            # dry-run
  npm run unionid:backfill -- --apply # 执行写入
  ```

  旧列与身份行均为空的历史账号无法离线获取 UnionID，需用户所属小程序绑定开放平台后重新登录。

### 订阅消息（可选）

用户在对应场景授权订阅后（积分小程序：兑换/提交补录时；测肤小程序：点击「开始测肤」时），官网在对应业务事件写入 NotificationOutbox，由 worker 发送小程序订阅消息。未订阅、无小程序身份、模板参数错误等永久状态进入 `SKIPPED`；网络与临时接口故障按指数退避重试。测肤报告按 `sessionId` 幂等，复测提醒按用户与 `lastTestAt` 幂等，子站重试不会重复创建通知：

| 事件 | 模板字段约定（微信公众平台按此创建） | 跳转页面 | 官网 env |
| --- | --- | --- | --- |
| 管理端「标记履约」发货 | 「发货通知」：`thing1`=物品（商品名称）/ `character_string2`=快递单号（未录入运单时 `-`）/ `thing3`=发货方式（顺丰速运） | `pages/records/records` | `MP_POINTS_TEMPLATE_SHIPPED` |
| 补录审核完成 | 「审核结果通知」：`date1`=审核时间（yyyy年M月d日 HH:mm）/ `thing2`=审核结果（已通过/未通过） | `pages/spent-adjustments/spent-adjustments` | `MP_POINTS_TEMPLATE_SPENT_REVIEW` |
| 测肤报告完成（analyze 完成；子站经内部 API 携带 `sessionId` 触发） | 公共模板库「检测报告生成提醒」：`thing1`=服务名称（"AI 肤质分析报告"）/ `thing2`=温馨提示（"报告已生成，点击查看"）/ `time3`=完结时间 | `pages/result/result?sessionId=…` | `MP_SKIN_TEMPLATE_REPORT_READY` |
| 测肤复测提醒（官网 cron「Send Retest Reminders」每日 10 点：子站 `/api/internal/retest-due` 出「上次测肤满 28 天」名单 → 按测肤周期入队；未订阅 43101 进入 `SKIPPED`） | 公共模板库「打卡提醒」：`thing1`=活动名称（"AI 肤质复测提醒"）/ `thing2`=温馨提示（"距上次测肤已28天，建议复测了解现状"）/ `time3`=提醒时间 | `pages/index/index` | `MP_SKIN_TEMPLATE_RETEST_REMINDER` |

模板 ID 未配置时对应消息不发送，也不会创建队列记录（无需改代码）。测肤内部接口的 `accepted` 表示通知已持久化接收，`queued` 表示本批接收渠道数；异步 `sent` 不再用于表示入队成功，最终状态以 NotificationOutbox 为准。外部 `dedupeKey` 会统一与用户 ID 和通知类型组合，避免跨用户/跨模板碰撞；部分渠道入队失败时返回实际成功的 `deliveryIds`。通知链接生产环境仅允许 HTTPS，非生产环境额外允许 HTTP。

**模板创建指引**（微信公众平台 → 功能 → 订阅消息，分别在**积分小程序**与**测肤小程序**账号下创建）：

1. 在**公共模板库**搜索并「选用」合适的模板（服务类目需与小程序已选类目一致），选用时从该模板的"常见关键词"中勾选所需关键词，**类型与序号**须与上表一致：

| 所属小程序 | 模板标题建议 | 关键词（按序号） | 预览示例（即字段实际取值） |
| --- | --- | --- | --- |
| 积分 | 发货通知 | ①物品 `thing` ②快递单号 `character_string` ③发货方式 `thing` | 物品：NIHPLOD 品牌帆布袋 / 快递单号：SF1234567890 / 发货方式：顺丰速运 |
| 积分 | 审核结果通知 | ①审核时间 `date` ②审核结果 `thing` | 审核时间：2026年10月16日 14:30 / 审核结果：已通过 |
| 测肤 | 检测报告生成提醒 | ①服务名称 `thing` ②温馨提示 `thing` ③完结时间 `time` | 服务名称：AI 肤质分析报告 / 温馨提示：报告已生成，点击查看 / 完结时间：2026-10-15 14:30 |
| 测肤 | 打卡提醒 | ①活动名称 `thing` ②温馨提示 `thing` ③提醒时间 `time` | 活动名称：AI 肤质复测提醒 / 温馨提示：距上次测肤已28天，建议复测了解现状 / 提醒时间：2026-10-16 10:00 |

2. 字段限制（服务端已按此截断，创建时无需担心）：`thing` ≤20 字符、`phrase` ≤5 字符、`time` 为 `yyyy-MM-dd HH:mm`、`date` 为 `yyyy年M月d日 HH:mm`、`character_string` ≤32 位字母数字、`number` 为数字。
3. 拿到模板 ID 后填：官网 `.env` 的 `MP_POINTS_TEMPLATE_SHIPPED` / `MP_POINTS_TEMPLATE_SPENT_REVIEW` / `MP_SKIN_TEMPLATE_REPORT_READY` / `MP_SKIN_TEMPLATE_RETEST_REMINDER`（改后 `pm2 restart nihplod-app --update-env`）；积分小程序端填其 `miniprogram/utils/env.ts` 的 `SUBSCRIBE_TMPL_SHIPPED` / `SUBSCRIBE_TMPL_SPENT_REVIEW`，测肤小程序端填 `miniprogram/config.js` 的 `SUBSCRIBE_TEMPLATES.REPORT_READY` / `SUBSCRIBE_TEMPLATES.RETEST_REMINDER`（均需重新上传版本）。
4. 验收路径：积分——真机兑换并勾选订阅授权 → 管理端「标记履约」→ 微信服务通知 → 点击进入「兑换记录」；测肤——真机点「开始测肤」勾选订阅 → 走完测肤流程 → 分析完成收「报告完成通知」→ 点击直达报告页；复测提醒——锚点是「上次测肤满 28 天」，无法当日验收，上线后观察官网日志 `[Cron] 复测提醒完成`（或管理端定时任务页手动触发确认链路）。（一次性订阅：若用户未勾选或授权额度已用尽，微信拒绝发送属正常业务，不重试）

### 备注

- access token 过期：资源端点返回 401 `invalid_token`（OAuth 口径）→ 静默 refresh 后重试一次；refresh 也失效则重新走登录流程；
- 资料编辑：`PATCH（兼容 PUT）/api/oauth/userinfo`（需 `profile:write`）支持昵称/头像/性别/生日；**生日为生日礼遇发放依据，首次设置后锁定**（清除后亦不可重设，服务端返回 `birthday_locked`）；头像先传 `POST /api/oauth/userinfo/avatar` 获取绝对 URL，再写入资料（头像地址仅接受官网域/OSS 域，其他外链返回 400）；
- 会话管理：登录签发会创建 OAuth 会话，用户可在官网「安全中心 → 授权管理」查看/撤销，撤销后 access token 立即失效（`introspect` 口径）；
- 账号注销：小程序端可自助提交/撤回（`/api/oauth/account/deletion`，冷静期默认 7 天、期间账号可用且可随时撤回）；与官网安全中心自助注销共用同一申请记录与频控桶（申请 3 次/天、撤回 5 次/天）；到期统一由官网执行任务匿名化；
- 换绑手机号不影响 `userId` 与积分数据；商城/对账请使用 `userId` 定位（详见「会员套餐/等级/积分同步」章节），不要依赖手机号。
- 兑换幂等：`requestId` 为**永久**唯一键（`userId + requestId`），重放返回原兑换结果且不比较新 payload；客户端应持久化未决 key，成功后再清除，避免页面重载后重复扣分。
- 即将过期积分：优先使用 `/api/oauth/points` 的 `expiringSoon`（服务端按最早到期批次计算、按可用余额封顶），不要用最近 20 条流水自行推算。
- 规则展示：使用 `/api/oauth/points/rules`，不要在客户端写死等级门槛/兑礼率/有效期。
- 安全中心：四个端点均需 `security:manage`；未在 `MINIPROGRAM_CLIENTS.oauthScopes` 与 OAuth Client scopes 同时开通时返回 403 `insufficient_scope`。
- 订阅消息：官网 env 的 `MP_POINTS_TEMPLATE_SHIPPED` / `MP_POINTS_TEMPLATE_SPENT_REVIEW` 必须与小程序 `SUBSCRIBE_TMPL_SHIPPED` / `SUBSCRIBE_TMPL_SPENT_REVIEW` 完全一致，否则服务端静默跳过。

---

## 常见问题

### Q: 回调页面报 "State 参数不匹配" 错误？

A: state 存储在 **sessionStorage** 中（按标签页隔离）。请确保：

1. 授权跳转与回调在**同一个标签页**完成——在新标签页打开回调 URL 会读不到 state；
2. 回调页面使用与发起登录相同的 `clientId`（state 按 clientId 隔离存储）；
3. 浏览器未禁用 sessionStorage（如部分隐私模式）。

### Q: 如何在后端验证 token？

A: 推荐两种方式：

1. **Introspection 端点（推荐，适用所有子项目）**：

```bash
curl -X POST https://nihplod.cn/api/oauth/introspect \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "client_id=YOUR_CLIENT_ID&client_secret=YOUR_SECRET&token=ACCESS_TOKEN"
```

> ℹ️ **Public Client 的免密 introspect**：Public Client（SPA/移动端，无 client_secret）可仅凭 `client_id` 调用 introspect，这是 RFC 7662 的常见取舍。服务端强制 audience 校验——**只能查询签发给该 client 自己的 token**，查询其它 client 的 token 一律返回 `active: false`（与"token 无效"不可区分），不会泄露其它子项目的会话信息。安全注意事项：
>
> - introspect 响应仅表示 token 状态，**不要把 `active: true` 当作用户身份凭证**；鉴权仍应基于有效 access token（userinfo / 本地 JWKS 验签）；
> - 浏览器端直接调用 introspect 会把 access token 暴露给前端代码，敏感后端服务建议由 Confidential Client 在服务端调用；
> - 免密路径与付费路径一样受 IP 与 client 级限流约束，请勿将其用作高频探活接口。

2. **本地 JWT 验证（仅内部 Confidential Client，需共享 RS256 公钥）**：

```typescript
import { createTokenVerifier } from "@nihplod/sso-verify";

// 方式 A：通过 JWKS 自动拉取公钥（推荐，支持密钥轮换）
const verifier = createTokenVerifier({
  jwksUri: "https://nihplod.cn/api/oauth/jwks",
  audience: "your-client-id",
  issuer: "https://nihplod.cn",
});

// 方式 B：直接配置公钥
const verifier = createTokenVerifier({
  accessTokenPublicKey: process.env.SSO_ACCESS_TOKEN_PUBLIC_KEY,
  audience: "your-client-id",
  issuer: "https://nihplod.cn",
});

const payload = await verifier.verify(token);
```

> ⚠️ **不要将 `JWT_ACCESS_SECRET`（HS256 对称密钥）分发给外部子项目。** 外部子项目请优先使用 Introspection；本地 JWT 验证仅适用于已与主站安全共享 RS256 公钥的内部服务。
>
> `@nihplod/sso-verify` 默认 `verificationMode: "auto"`：同时配置 `introspectionEndpoint + clientId` 时**优先 Introspection**（实时感知撤销）；仅配置公钥时走本地验签。若需旧版"本地优先"行为，显式设置 `verificationMode: "hybrid"`；高吞吐但非敏感场景可设 `"local"`，并自行承担撤销延迟。
> M2M（client_credentials）token 默认被用户态校验拒绝（其 `sub` 为 `client:<client_id>`）；确需校验 M2M token 时显式设置 `allowM2mTokens: true`，并自行判断 `client_type`。

> ⚠️ **本地 JWKS 验签无法实时感知撤销。** 用户撤销授权或管理员终止会话后，access token 在主站侧会立即失效（按 token 的 `sid` claim 校验会话状态），但本地验签只做离线签名校验，被撤销的 token 在其 TTL（默认 8 小时，可在后台按 client 调低）内仍会通过。需要即时获知撤销的子项目（如涉及敏感操作）应改用 Introspection 端点验证，或设置 `verificationMode: "introspection"` / 将 TTL 调至分钟级。

### Q: Public Client（SPA）调用 logout(true) 后，SSO 中心会话是否立即失效？

A: Public Client 调用 `sso.logout(true)` 会重定向到 SSO 中心的 end_session_endpoint（Discovery 获取，默认 `/api/oauth/end-session`）；`id_token_hint` 未过期且与当前会话一致时走免确认快速通道，**仅撤销该 client 在 SSO 中心的 OAuthSession 与 refresh_token** 并触发对应会话的 backchannel logout（RP 级登出，不动主站登录态）；hint 已过期或缺失时回落主站 `/logout` 确认页，由用户显式确认后退出当前设备的主站会话，勾选"同时退出所有设备和已授权的平台"才会撤销该用户全部会话。`@nihplod/sso-sdk` 在调用 `logout()`（不带参数）时，也会尝试携带 `client_id` 调用 `/api/oauth/revoke` 撤销当前 refresh_token（RFC 7009 允许 Public Client 仅使用 client_id 撤销）。

### Q: Next.js middleware 是否支持 PKCE？

A: 支持。`@nihplod/sso-sdk/next` 的 `createSsoMiddleware` 在 Edge Runtime 中使用 `crypto.subtle.digest("SHA-256")`
计算 code_challenge，并将 code_verifier 存入 httpOnly cookie 供 callback handler 使用。

### Q: 如何切换 Token 存储方式？

token **默认存储在 sessionStorage**（标签页级持久化：刷新/整页跳转后登录态保留，关闭标签页清除）。如需多 Tab 共享 / 关闭浏览器后保持登录，
可显式注入 localStorage 适配器：

```typescript
import { setTokenStorage, createSecureStorage } from "@nihplod/sso-sdk";

// persist: true → 使用 localStorage（多 Tab 同步，但 refresh_token 明文落盘，XSS 可窃取）
setTokenStorage(createSecureStorage({ persist: true }));

// persist: false（默认）→ sessionStorage（标签页级，隐私模式下降级为内存）
setTokenStorage(createSecureStorage({ persist: false }));
```

⚠️ `persist: true` 仅建议在 BFF/Confidential Client 或明确接受 XSS 风险的场景使用。
也可以传入任意实现 `TokenStorage` 接口（`get / set / remove`）的自定义存储。

### Q: 在哪里查看接入状态和统计数据？

A: 管理后台 → [SSO 客户端管理](/admin/oauth-clients) 页面。每个 Client 会显示活跃用户数和最近活跃时间。
