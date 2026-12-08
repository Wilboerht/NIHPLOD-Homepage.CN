# SSO 生产部署 Runbook

NIHPLOD 统一认证中心（nihplod.cn）生产部署操作手册。按本文档顺序执行即可完成一次完整的 SSO 上线或升级。

配套文档：[SSO 子项目接入指南](./sso-integration.md)。

## 目录

0. [历史凭证泄露应急轮换（优先执行）](#0-历史凭证泄露应急轮换优先执行)
1. [数据库迁移](#1-数据库迁移)
2. [环境变量清单](#2-环境变量清单)
3. [上线后冒烟清单](#3-上线后冒烟清单)
4. [回滚步骤](#4-回滚步骤)
5. [监控与告警建议](#5-监控与告警建议)

---

## 0. 历史凭证泄露应急轮换（优先执行）

仓库历史提交（`9d25b71d`、`c88bf598`、`53428f49`、`8ae9c479`）曾包含 `.env.production` 与 `.env.production.payment-template`（文件已删除，但内容仍在 git 历史中）。其中包含 `DATABASE_URL`、`JWT_SECRET`、`ADMIN_PASSWORD`、`WECOM_*`、`OPENAI/DEEPSEEK_API_KEY`、`NEXT_PUBLIC_AMAP_SECRET`、微信支付 API v3 key/商户私钥、支付宝配置等。凡曾克隆过仓库者均可读取，**必须按已泄露处理并全部轮换**：

1. **数据库密码**：在数据库控制台轮换 PostgreSQL 密码，更新部署环境中的 `DATABASE_URL`。
2. **应用密钥**（逐个重新生成 ≥32 字符强随机串，更新部署环境变量）：
   - `JWT_ADMIN_SECRET`、`JWT_ACCESS_SECRET`、`JWT_REFRESH_SECRET`、`JWT_WECHAT_BIND_SECRET`、`JWT_WECHAT_EXCHANGE_SECRET`、`JWT_ID_TOKEN_SECRET`、`JWT_LOGOUT_SECRET`
   - `LOGIN_ATTEMPT_HMAC_KEY`、`SMS_CODE_HMAC_KEY`
   - `ADVISOR_ADMIN_SSO_CLIENT_SECRET`（管理员 SSO 客户端密钥；断言签名已改为 RS256，旧的 `ADVISOR_ADMIN_SSO_SECRET` 轮换后直接删除）
   - `INTERNAL_API_KEYS`（重新签发并同步所有子项目）
   - 影响：轮换 `JWT_*_SECRET` 会使存量令牌/会话失效（用户需重新登录），选择低峰期执行。
3. **RS256 密钥对**：若生产使用 RS256，用 `npm run generate:oauth-rs256-keys` 重新生成
   `JWT_ACCESS_*` / `JWT_ID_TOKEN_*` 密钥对。轮换时把旧公钥写入 `JWT_OAUTH_*_PREV_PUBLIC_KEY`
   过渡一代，并相应调整 `JWT_OAUTH_*_KID`，待存量 token 过期后移除。
4. **第三方凭证**：阿里云 OSS/SMS AccessKey、高德 Key 与安全密钥、企业微信机器人 webhook 与应用
   secret、OpenAI/DeepSeek API Key、微信支付 API v3 key 与商户私钥、支付宝私钥——全部在各自控制台重置。
5. **管理员密码**：重置 `ADMIN_PASSWORD` 与后台全部管理员账号密码；`JWT_ADMIN_SECRET` 轮换或重启即
   使存量管理员会话失效。
6. **清理 git 历史**（需与所有克隆者协调，强制推送后旧克隆必须废弃）：
   ```bash
   git filter-repo --path .env.production --path .env.production.payment-template --invert-paths
   git push --force --all
   git push --force --tags
   ```
   随后检查 GitHub 仓库可见性，开启 secret scanning / push protection。
7. **防复发**：`.gitignore` 已含 `.env.*`；CI 增加 gitleaks 等密钥扫描；禁止把真实密钥写入仓库内任何
   文件（含文档、示例、脚本、测试 fixture）。

> 轮换完成前，不要把该仓库的任何副本分发到仓库外（打包、网盘、CI 缓存等）。

---

## 1. 数据库迁移

### 1.0 迁移历史已压缩为基线（0_init）— 先读这一节

历史上基线表由 `prisma db push` 创建，没有对应的 `CREATE TABLE` 迁移，导致全新数据库/灾备
库执行 `migrate deploy` 会在第一条迁移（`ALTER TABLE "LoginAttempt" ...`）就失败。现已把全部
历史迁移**压缩为单一基线**：

- `prisma/migrations/0_init/migration.sql`：基线建库脚本（含全部表、枚举、索引，以及 schema 无法
  表达的三个部分唯一索引：`SmsCode_phone_type_used_false_key`、
  `SpentAdjustmentApplication_userId_orderNo_active_key`（按用户隔离，防跨用户订单号枚举/抢占）、
  `UserAddress_userId_default_key`（每用户最多一条默认地址））。注意：`0_init` **不是**最终
  schema 的完整快照，`RefreshToken.revokedReason` 与 `OAuthAuthorizationCode.authTime` 由下方新增
  的增量迁移补齐（全新库也依赖这两条增量迁移，它们并非空操作）。
- `prisma/migrations/20260925000000_restore_oauth_unique_indexes/migration.sql`：恢复历史上被
  误删的 `OAuthAuthorizationCode_code_key` / `OAuthSession_sessionId_key` 唯一索引。
- `prisma/migrations/20260925000001_spent_order_unique_per_user/migration.sql`：把补录订单号的
  全局部分唯一索引替换为 `(userId, orderNo)` 部分唯一（存量库生效；全新库由 0_init 覆盖）。
- `prisma/migrations/20260925000002_user_address_single_default/migration.sql`：默认地址部分唯一
  索引（先对存量数据去重，只保留每用户最早的一条默认）。
- `prisma/migrations/20260925000003_refresh_token_revoked_reason/migration.sql`：`RefreshToken.revokedReason`
  可空列（区分"设备数超限淘汰/登出/改密/强制下线"等非泄漏撤销，避免正常重放被误判为 token 泄漏而反向吊销操作端）。
- `prisma/migrations/20260925000004_oauth_code_auth_time/migration.sql`：`OAuthAuthorizationCode.authTime`
  可空列（ID Token 的 `auth_time` claim，供 RP 校验 `max_age`）。
- `prisma/migrations/20261201000000_external_identity_namespace/migration.sql`：外部身份新增非空
  `identityNamespace`，小程序按 `clientId` 回填，并将唯一键改为 `(provider, identityNamespace, subjectId)`，
  防止不同微信 AppID 下的 OpenID 被错误合并。

**两条路径，按环境选择：**

| 环境 | 操作 |
| --- | --- |
| **已有数据库（生产/预发）** | 先 `npx prisma migrate resolve --applied 0_init`（只标记基线已应用，**不执行建表**），再 `npx prisma migrate deploy`（执行 restore-unique-indexes / spent-order / address-default / revoked-reason / auth-time 六个增量迁移）。`migrate deploy` 不会回看 `_prisma_migrations` 中的旧记录，但 `migrate status` 会（见 §1.2）。 |
| **全新数据库（灾备/本地）** | 直接 `npx prisma migrate deploy`，按 `0_init` → 六个增量迁移顺序建库（其中 `revoked-reason` 与 `auth-time` 为必要的 `ADD COLUMN`，并非空操作）。 |

> ⚠️ 已有库若跳过 `resolve --applied 0_init` 直接 `migrate deploy`，会因表已存在而报错（不会丢数据，
> 但部署中断）。执行 `resolve` 前请确认库中数据与当前 schema 一致（即此前已跑完旧迁移）。

### 1.1 正常流程

```bash
npx prisma migrate deploy
```

该命令按目录名顺序应用 `prisma/migrations/` 下所有未执行的迁移，生产环境**只使用此命令**，禁止使用 `prisma db push`。

### 1.2 迁移后验证

```bash
npx prisma migrate status
# 期望输出：Database schema is up to date!
```

> ⚠️ 走过 §1.0 "已有数据库"（squash + resolve）路径的库，`_prisma_migrations` 里会残留已从
> 仓库删除的旧迁移目录记录。`migrate deploy` 不受影响（不检查历史一致性），但 `migrate status`
> 会因 `historiesDiverge` 报 "The migration(s) from the database are not found locally" 并以
> 非零退出码结束。确认 `deploy` 已成功且 schema 正确后，可删除这些残留记录（**仅限已被 0_init
> 覆盖的旧迁移名**）后再以 `migrate status` 作为验收项：
>
> ```sql
> DELETE FROM _prisma_migrations
> WHERE migration_name NOT IN (
>   '0_init',
>   '20260925000000_restore_oauth_unique_indexes',
>   '20260925000001_spent_order_unique_per_user',
>   '20260925000002_user_address_single_default',
>   '20260925000003_refresh_token_revoked_reason',
>   '20260925000004_oauth_code_auth_time',
>   '20261201000000_external_identity_namespace'
> );
> ```

建议额外确认唯一索引已恢复（应返回 2 行）：

```sql
SELECT indexname FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN ('OAuthAuthorizationCode_code_key', 'OAuthSession_sessionId_key');
```

### 1.3 历史迁移引用（已压缩，仅排障参考）

- 旧迁移目录已删除（内容在 git 历史中可查）。此前文档提到的
  `20260728000003_add_wechat_exchange_nonce_types` 人工 `resolve` 处理方式**不再需要**。
- 迁移恢复：如需在本地临时复现旧迁移，可从 git 历史检出对应目录，但不要与压缩后的基线混用。

---

## 2. 环境变量清单

与 `.env.example` 对齐。生产部署前逐项核对。

### 2.1 强制项：7 个 JWT Secret

以下 7 个密钥**必须全部配置**，每个不少于 32 字符的强随机串，缺失时应用启动直接报错：

- `JWT_ADMIN_SECRET`
- `JWT_ACCESS_SECRET`
- `JWT_REFRESH_SECRET`
- `JWT_WECHAT_BIND_SECRET`
- `JWT_WECHAT_EXCHANGE_SECRET`
- `JWT_ID_TOKEN_SECRET`
- `JWT_LOGOUT_SECRET`

生成命令：

```bash
# Linux / macOS
openssl rand -hex 32

# Windows PowerShell
[System.Convert]::ToBase64String((New-Object System.Security.Cryptography.RNGCryptoServiceProvider).GetBytes(32))
```

⚠️ 严禁使用 `dev-*-secret-` 等可预测模式；对称 JWT 密钥仅由主站持有，子站通过 RS256/JWKS 或 Introspection 验签，不得为了单点登录在各站共享这些 Secret。

### 2.2 生产环境强制项

| 变量 | 要求 |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | 必须为正式域名（如 `https://nihplod.cn`），**不允许 localhost**，OAuth 回调地址拼接依赖它 |
| `JWT_ID_TOKEN_PRIVATE_KEY` / `JWT_ID_TOKEN_PUBLIC_KEY` | RS256 密钥对，生产**必须**配置。SDK 一律拒绝 HS256 签名的 id_token，未配置时子项目回调会全部失败 |
| `JWT_ACCESS_PRIVATE_KEY` / `JWT_ACCESS_PUBLIC_KEY` | RS256 密钥对，生产**必须**配置（`src/lib/jwt.ts` / `server-init.ts` 启动强校验）；否则启动直接报错，除非显式设置 `ALLOW_HS256_FALLBACK=true`（不推荐） |
| `TOKEN_BLACKLIST_STORAGE` | 必须显式设为 `database`。多实例部署时 memory 模式各实例黑名单不互通，撤销无法即时生效 |
| `RATE_LIMIT_STORAGE` | 必须显式设置（生产多实例用 `database`），防止限流被多实例绕过 |
| `LOGIN_ATTEMPT_HMAC_KEY` | 必须配置且不少于 32 字符。LoginAttempt 表以 HMAC-SHA256 存储登录标识符，缺失时应用启动直接报错；生成方式同 2.1（`openssl rand -hex 32`） |
| `SMS_CODE_HMAC_KEY` | 必须配置且不少于 32 字符（`src/lib/server-init.ts` 启动强校验），用于验证码 HMAC |
| `TRUST_PROXY` / `TRUST_PROXY_HOPS` | 生产必须 `TRUST_PROXY=true`，并按实际反向代理层数配置 `TRUST_PROXY_HOPS`（取 XFF 从右往左第 N 个条目；缺失时运行时抛错、IP 限流失效） |
| `ALI_OSS_PRIVATE_BUCKET` | 消费补录凭证（含个人信息）的生产存储；未配置时生产环境上传 fail-closed（503）。仅本地开发或显式 `ALLOW_PUBLIC_SPENT_PROOF_STORAGE=true` 才回退公开存储 |

可使用 `npm run check:sso-config` 逐项核对本节全部强制项（输出 PASS/FAIL 清单，任一 FAIL 退出码为 1）。

### 2.3 Logout Token 密钥对（生产必须）

生产**必须**配置（`src/lib/jwt.ts` 启动强校验，缺失且未显式设置 `ALLOW_HS256_FALLBACK=true` 时启动直接报错；
`npm run check:sso-config` 也按 FAIL 处理）。与 `JWT_ID_TOKEN_*` 一起一次生成：

- `JWT_LOGOUT_TOKEN_PRIVATE_KEY` / `JWT_LOGOUT_TOKEN_PUBLIC_KEY` — backchannel logout / profile 事件 token 签名

> 历史版本中该密钥对为"推荐项"且缺失时静默回退 HS256。该回退意味着对称密钥需分发给全部子站、
> 且与 access token 信任边界混淆，现已改为生产强制 RS256（`ALLOW_HS256_FALLBACK=true` 仅作紧急回滚逃生门）。

生成命令（输出即为单行 `.env` 格式，PEM 换行已转义为字面 `\n`，直接复制即可）：

```bash
npm run generate:oauth-rs256-keys
```

⚠️ `*_PRIVATE_KEY` 是最高机密，严禁提交 Git、发到聊天工具或写入日志；请通过密钥管理系统分发，用完清除终端滚动缓冲。

### 2.4 密钥轮换流程

JWKS 端点支持同时暴露当前与上一代公钥，实现无感轮换：

1. 生成新密钥对（同上命令）；
2. 保持旧密钥对为当前签名密钥，暂时把**新公钥和新 kid**配置到 `*_PREV_PUBLIC_KEY` / `*_PREV_KID`，发布上线并等待至少 60 秒，通过 `/api/oauth/jwks` 确认新旧两个 kid 均已可见；
   - 对应变量：`JWT_OAUTH_ACCESS_PREV_PUBLIC_KEY`、`JWT_OAUTH_ID_TOKEN_PREV_PUBLIC_KEY`、`JWT_LOGOUT_TOKEN_PREV_PUBLIC_KEY`
   - kid 默认值：当前 `access-token-rs256-v1` / `id-token-rs256-v1` / `logout-token-rs256-v1`，上一代默认 `-v0`
3. 一次性交换两组配置：当前密钥改为**新密钥对和新 kid**，`*_PREV_*` 改为**旧公钥和旧 kid**。这样发布前后的 JWKS 公钥集合保持不变，缓存中始终同时存在新旧公钥，验证侧按 kid 匹配，不会产生新 kid 不可见窗口；
4. 待旧密钥签发的 token 全部过期后，移除 `*_PREV_*` 配置。access token 有效期默认为 8 小时（按 Client 可通过 `accessTokenTtlSeconds` 配置，范围 60–86400 秒），id_token 固定为 1 小时（`src/lib/jwt.ts` 硬编码），按实际配置的最大值等待即可。

**`INTERNAL_API_KEYS` 轮换（零停机）**：官网条目支持可选 `previousSecrets` 字段（上一代 secret 数组），宽限期内官网同时接受新旧 secret 签名的请求，子站无需感知：

1. 生成新 key/secret（`npm run generate:internal-api-keys -- <project>`），将官网条目更新为 `{"project":"...","key":"<新key>","secret":"<新secret>","previousSecrets":["<旧secret>"]}`，重启官网；
2. 子站切换为新 key/secret 并部署（子站侧只保存当前值，无需 `previousSecrets`）；
3. 全部子站切换完成后，从官网条目移除 `previousSecrets`，重启官网。

历史 secret 同样要求 ≥32 字符且不得为 `.env.example` 示例值，非法条目在启动解析时丢弃并告警。

### 2.5 Embed 嵌入配置

- `EMBED_ALLOWED_ORIGINS`（服务端，CSP `frame-ancestors`）与 `NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS`（客户端 postMessage targetOrigin 白名单）**两个值必须完全一致**，均为逗号分隔的完整 origin，例如：

```bash
EMBED_ALLOWED_ORIGINS=https://smart.nihplod.cn,https://mall.nihplod.cn
NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS=https://smart.nihplod.cn,https://mall.nihplod.cn
```

- 不启用 `/account/embed` 嵌入时**两个都不配置**，此时 `frame-ancestors` 默认仅 `'self'`（仅允许同源嵌入）。
- ⚠️ `NEXT_PUBLIC_EMBED_ALLOWED_ORIGINS` 在**构建期内联**进前端 bundle：修改后必须重新执行 `npm run build` 并重新发布，仅重启进程不会生效（服务端 `EMBED_ALLOWED_ORIGINS` 为运行时读取，重启即可生效）。
- `/account/embed`、`/privacy/embed`、`/terms/embed` 的 `X-Frame-Options` 已在 `next.config.mjs` 中置空（由 CSP `frame-ancestors` 白名单控制），现代浏览器以 CSP 为准。

### 2.6 迁移期临时开关

`ALLOW_HS256_FALLBACK=true` 允许 access_token / id_token 在 RS256 验证失败后回退 HS256 验签，**仅供新旧密钥体系迁移过渡期临时启用**。过渡期结束必须改回 `false`（生产默认值）。长期开启会让 HS256 secret 泄露可直接伪造 token。

### 2.7 SSRF / DNS rebinding 防护

`redirect_uri` 只用于浏览器重定向，主站不会主动向其发起服务端请求。Backchannel Logout、资料/状态 Webhook 的实际服务端投递统一经过 `src/lib/outbound-http.ts`：

- 仅允许 HTTPS、禁止 URL 内嵌凭据、不跟随重定向；
- 连接前解析全部 DNS 地址，任一私网/保留地址即拒绝；
- 使用 undici Agent 固定已验证的解析结果，避免检查后再次解析造成 DNS rebinding；
- 限制超时与响应体大小。

仍建议配合出口防火墙/代理实施最小权限网络策略，禁止主站实例访问不必要的内网服务与云元数据地址，作为独立防线。`npm run check:sso-config` 还会检查 RSA PEM 可解析性、公私钥配对及当前/历史 JWKS kid 唯一性；管理员 SSO 未启用时，其未配置项显示 SKIP 而不是 FAIL。

### 2.8 定时任务（本地 cron / 外部调度器）

清理类任务（过期 Refresh Token / Token 黑名单 / 限流记录 / 验证码 / 授权码 / 审计日志等）与重投类任务（Backchannel Logout、资料变更 Webhook）有两种运行模式，**二选一**：

1. **进程内 cron（默认）**：`ENABLE_LOCAL_CRON=true`，由 node-cron 在应用进程内按周期执行。
   ⚠️ **多实例部署时仅允许一个实例设 `ENABLE_LOCAL_CRON=true`**——当前没有领导者选举，多实例同时开启会让重投类任务被重复投递、清理类任务重复执行。
2. **外部调度器**：`ENABLE_LOCAL_CRON=false`，配置 `CRON_SECRET`（≥32 字符强随机串），由 K8s CronJob / 系统 crond 等周期性调用：

```bash
curl -X POST "https://nihplod.cn/api/cron/run" \
  -H "Authorization: Bearer <CRON_SECRET>"
```

`POST /api/cron/run` 依次触发全部清理类任务（运行记录落库 `CronTaskRun`，`trigger=external`，可在管理端「定时任务」页面查看）；请求体传 `{"taskName": "<任务名>"}` 可单独触发指定任务。新增任务包括：`Process Notification Outbox`（通知发件箱，建议每分钟）、`Cleanup Notification Outbox`、`Auto Complete Redemptions`、`Close Stale After-Sales`、`After-Sales Aging Alert`、`Reap Stale Cron Runs`。建议调度频率不低于每小时一次（过期 nonce / Token 黑名单记录按小时清理）。

补充：失败队列（Backchannel / 资料 Webhook）支持管理端手动重投，重投采用**原子认领**（先删除记录再投递，失败按退避重建），与 cron 重投并发时不会重复投递；失败队列接口不回传 `payload`（含用户资料快照 PII）。子站管理员会话撤销失败也写入数据库补偿队列，由 `Retry Failed Webhook Deliveries` 周期任务自动重投。进程内 cron 任务会写入 `CronTaskRun` 的 `RUNNING/SUCCESS/FAILED/TIMEOUT/SKIPPED` 状态并保留心跳；崩溃或锁失效的 `RUNNING` 由 `Reap Stale Cron Runs` 回收，外部调度器端点整体失败时返回 500（便于调度平台告警）。

`POST /api/cron/run` 使用数据库事务级 advisory lock 做**跨实例互斥**：已有调度在执行时返回 409 `ALREADY_RUNNING`（调度器可按普通失败重试，不会并发执行大批 `deleteMany`）；整次调度超时（默认 280s）时事务回滚并自动释放锁，返回 500 `CRON_RUN_FAILED`。审计日志（`AuditLog`）保留期由 `AUDIT_LOG_RETENTION_DAYS` 控制（默认 1825 天，允许 30–3650）。到期清理默认不自动执行：仅 owner 在后台「审计保留」页通过 TOTP 发起，由独立 worker 使用 `audit_retention` 角色执行；未归档/未备份/法律保留中的记录不会被删除。

### 2.9 凭证变更与会话撤销口径

以下操作会触发服务端集中撤销（`src/lib/session-revocation.ts`，对失败不阻断主流程）：

| 操作 | 内部 refresh token（保留当前设备） | OAuth 作用域 refresh token | OAuthSession + backchannel |
| --- | --- | --- | --- |
| 修改密码（`/api/user/password`） | 撤销其余设备，保留当前 Cookie 设备 | 全部撤销 | 全部撤销并通知子站 |
| 首次设密（`/api/user/password/set`） | 全部撤销（无当前 refresh token 时） | 全部撤销 | 全部撤销并通知子站 |
| 重置密码（`/api/auth/reset-password`） | 全部撤销 | 全部撤销 | 全部撤销并通知子站 |
| 换绑手机号（`/api/user/phone`） | 撤销其余设备，保留当前设备 | 全部撤销 | 全部撤销并通知子站 |

管理员安全约定：**只有 `owner` 角色可修改其他管理员的密码/邮箱，且 owner 不可删除自己或最后一个 owner**（`src/lib/admin-safety.ts`，含数据库 advisory lock 防并发绕过）；管理员登录 TOTP 与资金类操作 TOTP 均按一次性使用处理（同码在有效窗口内跨实例重放会被拒绝）。

### 2.10 测肤子站管理员 SSO（RS256 + JWKS）

主站 → Skin-Advisor 的管理员 SSO 断言**必须使用 RS256**：主站持有私钥，子站只从 `/api/oauth/jwks` 获取公钥验签。历史上双方共享的 `ADVISOR_ADMIN_SSO_SECRET` / `ADMIN_SSO_SECRET` 已弃用——共享密钥意味着子站被攻破后可伪造任意管理员（含 `super_admin`）。

主站配置（`ADVISOR_ADMIN_SSO_ENABLED=true` 时全部必填）：

```bash
ADVISOR_ADMIN_SSO_CLIENT_ID=skin-advisor-admin
ADVISOR_ADMIN_SSO_CLIENT_SECRET=<≥32 字符强随机串>
ADVISOR_ADMIN_SSO_REDIRECT_URI=https://smart.nihplod.cn/api/admin/auth/sso/callback
ADVISOR_ADMIN_SSO_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n..."
ADVISOR_ADMIN_SSO_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\n..."
ADVISOR_ADMIN_SSO_KID=advisor-admin-rs256-v1
```

生成密钥对：

```bash
npm run generate:admin-sso-keys
```

子站配置：默认从 `ADMIN_SSO_TOKEN_URL` 同源拉取 JWKS（`/api/oauth/jwks`；同机部署会走 `127.0.0.1`，无需绕公网/Cloudflare），无需共享密钥；如需离线固定公钥，可配置 `ADMIN_SSO_PUBLIC_KEY`，或用 `ADMIN_SSO_JWKS_URL` 覆盖 JWKS 地址。

**迁移顺序（零中断）**：

1. 子站先发布支持 RS256/JWKS 的版本，并保留 `ADMIN_SSO_ALLOW_LEGACY_HS256=true` + 旧 `ADMIN_SSO_SECRET` 作为回退；
2. 主站配置 RS256 密钥对后发布（`ADVISOR_ADMIN_SSO_SIGNING_ALG` 无需设置，默认 RS256）；
3. 观察 `admin_sso_authorize` / `admin_sso_token` 审计与子站登录成功率；
4. 子站删除 `ADMIN_SSO_SECRET` 与 `ADMIN_SSO_ALLOW_LEGACY_HS256`；主站删除 `ADVISOR_ADMIN_SSO_SECRET`。

**回滚/应急**：主站临时设置 `ADVISOR_ADMIN_SSO_SIGNING_ALG=HS256` 并保留旧共享密钥即可回退（`npm run check:sso-config` 会将该状态标记为 FAIL，提醒尽快恢复 RS256）。

**密钥轮换**：与 OAuth 密钥轮换一致——先把旧公钥配置到 `ADVISOR_ADMIN_SSO_PREV_PUBLIC_KEY` / `ADVISOR_ADMIN_SSO_PREV_KID` 并发布，再切换私钥/公钥与 `ADVISOR_ADMIN_SSO_KID`，待旧断言全部过期（60 秒）后移除 `*_PREV_*`。

**验收**：

```bash
# 主站 JWKS 应包含管理员公钥（kid=advisor-admin-rs256-v1）
curl -s https://nihplod.cn/api/oauth/jwks | grep -o 'advisor-admin-rs256-v1'

# 配置检查：管理员 SSO 启用时应无 FAIL
npm run check:sso-config
```

### 2.11 BA 证书平台管理员 SSO + 举报整合

BA（ba.nihplod.cn）复用同一把管理员 RS256 断言密钥，新增 `ba-admin` 客户端；BA 只通过 JWKS 验签，不持有私钥。

**主站配置**：

> 首次部署先设 `BA_ADMIN_SSO_ENABLED=false`，完成 BA 数据库/构建/环境变量后再切换为 `true`。

```bash
BA_ADMIN_SSO_ENABLED=true
BA_ADMIN_SSO_CLIENT_ID=ba-admin
BA_ADMIN_SSO_CLIENT_SECRET=<≥32 字符强随机串>
BA_ADMIN_SSO_REDIRECT_URI=https://ba.nihplod.cn/api/admin/auth/sso/callback
BA_ADMIN_SSO_AUDIENCE=ba-admin
BA_ADMIN_SSO_NAME="BA 证书平台"
BA_INTERNAL_API_BASE=http://127.0.0.1:3001
```

- BA 面板角色：`owner` / `ba:admin` → `super_admin`；`ba:access` → `auditor`。`ba:admin` 会自动包含全部 `ba:*` 权限。
- BA 管理员统一由主站创建/授权，BA 工作台不再提供本地管理员 CRUD；仅保留 `npm run init:break-glass` 创建的应急账号。
- 历史本地管理员用 `npm run audit:local-admins` 检查，完成主站映射后加 `-- --apply` 禁用非 break-glass 本地账号。
- 迁移映射前，先在主站管理员权限中给 Candy 勾选 `ba:access`；Walter/Hank 为 owner，自动拥有 `ba:admin`。
- BA 举报处理权限独立：`ba:complaints:read` / `write` / `delete` / `sensitive:read`；`write`、`delete`、`sensitive:read` 隐含 `read`。
- 只有 `ba:complaints:*` 的管理员可在主站留言页处理举报，**不能进入 BA 面板**（BA 面板仍需 `ba:access` / `ba:admin`）。
- 主站 `INTERNAL_API_KEYS` 必须增加 `project=ba` 条目，并把同一份 key/secret 写入 BA `.env.local` 的 `INTERNAL_API_KEYS`。

**BA 配置**（`/var/www/BA-NIHPLOD/.env.local`）：

```bash
ADMIN_SSO_ENABLED=true
ADMIN_SSO_AUTHORIZE_URL=https://nihplod.cn/admin/sso/authorize
ADMIN_SSO_TOKEN_URL=http://127.0.0.1:3000/api/admin/sso/token
ADMIN_SSO_STATUS_URL=http://127.0.0.1:3000/api/admin/sso/status
ADMIN_SSO_CLIENT_ID=ba-admin
ADMIN_SSO_CLIENT_SECRET=<与主站 BA_ADMIN_SSO_CLIENT_SECRET 同值>
ADMIN_SSO_REDIRECT_URI=https://ba.nihplod.cn/api/admin/auth/sso/callback
ADMIN_SSO_AUDIENCE=ba-admin
ADMIN_SSO_LOCAL_LOGIN_MODE=all   # 迁移期；最终改 break-glass
ADMIN_SSO_EMAIL_FALLBACK=false
ADMIN_SSO_SESSION_TTL_MINUTES=480
INTERNAL_API_KEYS='[{"project":"ba","key":"...","secret":"..."}]'
MAIN_SITE_INTERNAL_BASE=http://127.0.0.1:3000
BA_EVIDENCE_TOKEN_SECRET=<≥32 字符强随机串>
```

- 本地应急账号：`npm run init:break-glass` 创建 `ba-emergency` 并输出 TOTP secret；将输出的 `BA_BREAK_GLASS_ENABLED/USERNAME/TOTP_SECRET` 写入 env。
- 迁移映射（在 BA 执行）：
  ```bash
  cp scripts/admin-sso-mapping.example.json scripts/admin-sso-mapping.json
  # 1) 先只绑定 external_admin_id，保留本地登录，避免锁死
  node scripts/admin-sso-migrate.mjs --mapping scripts/admin-sso-mapping.json
  node scripts/admin-sso-migrate.mjs --mapping scripts/admin-sso-mapping.json --apply
  # 2) 开启 SSO 并逐个验证管理员；确认后可强制切换并撤销旧会话
  node scripts/admin-sso-migrate.mjs --mapping scripts/admin-sso-mapping.json --apply --cutover
  ```
- 最终态：`ADMIN_SSO_LOCAL_LOGIN_MODE=break-glass`，SSO 账号拒绝本地密码登录。
- BA 举报通知：提交后调主站 `/api/internal/ba/complaint-submitted`，由主站写入 WECOM 通知 Outbox（按 complaintId 幂等，worker 每分钟发送并自动重试）；BA 侧 `retry-complaint-alerts` cron 可保留作为额外保险。
- BA cron（每 5 分钟）：

```cron
*/5 * * * * cd /var/www/BA-NIHPLOD && /usr/local/bin/node scripts/run-cron.mjs /api/cron/admin-sso-sync >> /var/log/ba-admin-sso-sync.log 2>&1
*/5 * * * * cd /var/www/BA-NIHPLOD && /usr/local/bin/node scripts/run-cron.mjs /api/cron/retry-complaint-alerts >> /var/log/ba-complaint-alerts.log 2>&1
```

- Nginx：BA `/api/internal/` 仅允许 127.0.0.1，`/api/evidence/` 保持公开但必须带短时签名 Token。
- BA 运行时使用 Node 24（PM2 `interpreter=/usr/local/bin/node`）。
- 数据库变更执行 `db/schema.sql` 或 `db/migrate-20261112-01-ba-admin-sso-complaints.sql`，再 `npx prisma generate`。

**验收**：

```bash
# 主站 JWKS 仍含管理员公钥
curl -s https://nihplod.cn/api/oauth/jwks | jq -r '.keys[]?.kid'

# BA 面板 SSO 登录
open https://ba.nihplod.cn/api/admin/auth/sso/start?return_to=/workbench

# 举报同步
cd /var/www/BA-NIHPLOD
/usr/local/bin/node scripts/run-cron.mjs /api/cron/admin-sso-sync
/usr/local/bin/node scripts/run-cron.mjs /api/cron/retry-complaint-alerts
```

---

## 3. 上线后冒烟清单

按顺序逐项执行，全部通过才算上线完成。

### 3.1 授权码全流程

1. 浏览器访问子站，触发跳转 `https://nihplod.cn/api/oauth/authorize?...`；
2. 完成登录（账号密码 / 短信 / 微信任一方式）；
3. 出现 consent 授权页（`/login?mode=consent&...`），确认授权；
4. 302 回到 `redirect_uri?code=xxx`，子站用 code + PKCE 调 `POST /api/oauth/token` 换得 `access_token` + `refresh_token` + `id_token`；
5. 带 access_token 调 `GET /api/oauth/userinfo` 返回用户信息；
6. 调 `POST /api/oauth/token`（`grant_type=refresh_token`）能换到新 token；
7. 调 `POST /api/oauth/revoke` 撤销后，再调 userinfo 应立即返回 **401**。

命令行快速验证（替换实际值）：

```bash
# userinfo 应返回用户 JSON
curl -i -H "Authorization: Bearer <access_token>" https://nihplod.cn/api/oauth/userinfo

# 撤销（Confidential Client 必须提供 client_secret；Public Client 可省略）
curl -i -X POST https://nihplod.cn/api/oauth/revoke \
  -d "token=<refresh_token>&client_id=<client_id>&client_secret=<client_secret>"

# 撤销后 userinfo 应立即 401
curl -i -H "Authorization: Bearer <access_token>" https://nihplod.cn/api/oauth/userinfo
```

### 3.2 弹窗登录（popup 模式）

通过 SDK 弹窗方式登录，授权成功后回调 URL 中原样回显 `popup_nonce` 参数（服务端仅透传不入库），SDK 侧比对一致才接受 token。验证要点：弹窗完成登录后父窗口收到回调且 nonce 匹配，篡改 nonce 的回调被拒绝。

### 3.3 Embed 嵌入（如已启用）

父页面 iframe 嵌入 `https://nihplod.cn/account/embed`：

1. iframe 加载完成后父窗口收到 `NIHPLOD_SSO_READY` 消息；
2. 用户在主站登出，父窗口收到 `NIHPLOD_SSO_LOGOUT`；
3. 用户撤销授权，父窗口收到 `NIHPLOD_SSO_REVOKE`（含 `clientId`）；
4. 非白名单 origin 的父页面无法嵌入（CSP 拦截）且不收到消息。

CSP `frame-ancestors` 响应头检查：

```bash
curl -sI https://nihplod.cn/account/embed | grep -i content-security-policy
# 期望 frame-ancestors 包含 'self' 及 EMBED_ALLOWED_ORIGINS 中的全部 origin
```

未启用 embed 时，期望输出仅 `frame-ancestors 'self'`。

### 3.4 撤销即时性

在管理后台撤销某用户的授权（或用户在账号设置中撤销）后，**立即**用该用户的 access_token 调 userinfo，应返回 401（access_token 携带的 `sid` 指向 `OAuthSession`，验证时直接查库，`revokedAt` 非空即 fail-closed，与黑名单存储模式无关）。若延迟超过数秒，确认多实例共用同一数据库、各实例时钟正常；`TOKEN_BLACKLIST_STORAGE=database` 影响的是按 `jti`/用户级的主动黑名单写入与其他端点的即时撤销。

### 3.5 Backchannel Logout 投递

1. 子站 Client 在管理后台配置 `backchannel_logout_uri`；
2. 用户在主站登出或撤销授权；
3. 子站应收到 `POST` 请求，body 为 `logout_token=<JWT>`（form 编码）；
4. 用 JWKS 公钥验签 logout token，`events` 含 `http://schemas.openid.net/event/backchannel-logout`；
5. 主站日志无 `[SLO] Backchannel logout 通知失败` 告警（服务端会对失败投递重试一次，间隔 2 秒，单次请求超时 5 秒）。

---

## 4. 回滚步骤

### 4.1 代码回滚

除 `20261201000000_external_identity_namespace` 外，回滚到上一个版本镜像/构建产物并重启即可，**无需回退数据库**：

- `20260925000000_restore_oauth_unique_indexes` / `20260925000001_spent_order_unique_per_user` /
  `20260925000002_user_address_single_default`：仅恢复/替换索引，旧代码读取不受影响；
- `20260925000003_refresh_token_revoked_reason` / `20260925000004_oauth_code_auth_time`：
  仅新增可空列，旧代码忽略未知列；
- `20261201000000_external_identity_namespace` 会更改外部身份唯一索引。已应用该迁移后不得直接回滚到
  旧代码；如需回滚，必须先暂停多小程序写入，确认没有跨命名空间重复 subjectId，再恢复旧唯一索引并部署旧代码，
  或优先使用数据库备份/前滚修复。
- 更早的 `20260811161200_oauth_client_secret_rotation`、`20260811161300_token_blacklist_dpop_jti`
  已被压缩进 `0_init` 基线（目录已删除），其字段/枚举值仍存在于基线中。

PostgreSQL 枚举值无法安全删除，因此**不要**尝试手工回退枚举相关变更。

### 4.2 sid 会话机制的向后兼容

新签发的 token 携带 `sid` claim 关联 `OAuthSession`，撤销后即时失效。上线前签发的旧 token **没有 sid**，验证时会跳过 sid 校验，按其原有过期时间自然过期（access token 默认 8 小时，按 Client 的 `accessTokenTtlSeconds` 配置，上限 86400 秒；id_token 固定 1 小时），不会因为上线新机制而被强制失效，也不会绕过撤销检查以外的任何校验。回滚代码后，带 sid 的 token 由旧代码忽略 sid 字段，同样按原逻辑验证，无兼容问题。

### 4.3 配置回滚

- 若回滚后仍需 RS256 验签兼容，确认 `ALLOW_HS256_FALLBACK` 与 `*_PREV_PUBLIC_KEY` 配置与回滚版本的代码匹配；
- 环境变量本身不做版本管理，变更前在密钥管理系统保留上一代值，回滚时恢复即可。

---

## 5. 监控与告警建议

### 5.1 应告警的 SSO 信号

| 信号 | 日志 / 审计事件关键字 | 告警建议 |
| --- | --- | --- |
| Backchannel logout 投递失败 | 日志 `[SLO] Backchannel logout 通知失败`；审计事件 `backchannel_logout` 且 `success: false` | 单次失败可观察，同一 clientId 连续失败告警（子站登出状态将不一致） |
| 资料变更 webhook 投递失败 | 审计事件 `profile_webhook` 且 `success: false`（失败会落 `WebhookDeliveryFailure` 补偿队列，cron 每 15 分钟重投，超 10 次丢弃） | 同一 clientId 连续失败告警（子站用户资料缓存将长期不一致） |
| Refresh token 重用检测 | 审计事件 `status_change` 且 `detail.action = "refresh_token_family_revoked"`（落库字段：`event="status_change"`，`detail` 内含 `action` / `reason` / `familyRevokedCount`） | 出现即告警（可能是 refresh token 泄露后的重放，整个 token family 已被强制撤销） |
| 授权码重放 | 审计事件 `token` 且 `success: false`、`detail.reason = "code_replay_all_tokens_revoked"`（良性并发重试记为 `code_replay_benign_retry`，可不告警） | 出现即告警（同一 code 二次使用，该 code 签发的所有 token 已被撤销） |
| Introspect 端点失败率 | `/api/oauth/introspect` 返回非 200 / `active: false` 占比 | 失败率突增告警（可能密钥配置错误或子站 token 大面积失效） |
| 登录失败激增 | 登录接口审计 / 日志中的失败记录 | 单位时间失败数超基线告警（可能撞库攻击） |
| 限流 429 激增 | 各 OAuth 端点 429 响应数 | 激增告警（可能暴力破解或异常客户端轮询；同时确认 `RATE_LIMIT_STORAGE=database` 已生效） |

### 5.2 审计事件查询入口

所有 SSO 审计事件（登录、授权、token 签发/刷新/撤销、backchannel logout 投递等）落库 `SsoAuditEvent` 表，可通过以下入口查询：

- **管理后台页面**：`/admin/oauth/audit`（旧路径 `/admin/sso-audit` 会 301 重定向）— 按事件类型、用户、Client、时间范围筛选；
- **API**：`GET /api/admin/oauth/audit` — JSON 查询；追加 `?export=csv` 参数导出 CSV（字段：`id,event,userId,clientId,clientName,ip,success,createdAt`）。注意：CSV 导出**单次最多 5000 行**（`take: 5000`，响应不额外标记截断），全量取证请分时间窗口多次导出或直接查询 `SsoAuditEvent` 表。

```bash
# 导出 CSV 示例（需管理员鉴权 Cookie / Token）
curl -b "<admin_cookie>" \
  "https://nihplod.cn/api/admin/oauth/audit?export=csv" -o sso-audit.csv
```

建议将日志采集（应用 stdout）与审计表查询结合：实时告警走日志关键字，事后取证走审计事件导出。

---

## 附：部署顺序速查

```bash
# 1. 迁移数据库
#    已有库（含生产）：首次升级需先把压缩基线标记为已应用（见 1.0），仅一次
npx prisma migrate resolve --applied 0_init   # 仅既有库需要；全新库跳过
npx prisma migrate deploy
npx prisma migrate status

# 2. 核对环境变量（第 2 节全部强制项）

# 3. 发布应用并滚动重启

# 4. 执行冒烟清单（第 3 节）

# 5. 确认告警规则生效（第 5 节）
```
