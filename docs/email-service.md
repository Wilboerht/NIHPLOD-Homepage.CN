# 邮件服务（共享邮箱收发）

管理页：`/admin/email`（需要 `email:read`；发信需要 `email:write`；邮箱管理需要 `email:accounts:write`；管理员凭据仅 owner 可见）。

## 能力

- 多个阿里云企业邮箱独立账号（IMAP 收信 / SMTP 发信），默认发件 `service@nihplod.cn`。
- 收件箱、已发送本地副本、附件私有存储与鉴权下载、快速回复、HTML 富文本写信（收件人/抄送/密送/附件/公司签名）。
- 带附件的发信进入异步队列，由后台任务发送；页面「发送队列」可查看进度并重试失败任务，避免大附件触发 Cloudflare 100s 超时。
- 邮箱级 ACL：每个邮箱可配置 `admin/ops/support/hr/finance` 可见角色，owner 始终可见；列表、详情、附件、发信、同步、未读计数与发送队列均按 ACL 过滤。
- 会话视图：详情页可查看同一 Message-ID 线程；草稿箱支持保存/继续编辑/删除，附件随草稿保存到私有存储，发送成功后自动删除草稿；正文输入后自动保存，附件变更需点「存草稿」；页面「附件维护」可手动触发修复与补扫。
- 同步对账：默认每小时（`EMAIL_SYNC_RECONCILE_INTERVAL_MS`）与服务端核对删除/移动、已读/星标；服务端已删除/移动走的邮件会从本地缓存移除，本地已读/星标也会回写 IMAP；首次同步/UIDVALIDITY 重建不触发企微新邮件通知。
- 同步告警：单次失败仅在邮箱账号详情展示；同一邮箱连续失败 3 次或持续失败 15 分钟后才进入全局系统告警，同步成功后清零失败次数并自动恢复。
- 附件安全：可选 ClamAV 扫描；收信附件标记「已隔离」并阻止下载/内联渲染，发信/草稿附件发送或保存前扫描并阻断感染文件；扫描失败默认也阻断，可配置；每 6 小时补扫历史附件并尝试从 IMAP 补齐缺失附件。
- 新邮件通过既有企业微信通知 Outbox 推送到综合管理群与运营群（分别需配置 `WECOM_BOT_WEBHOOK`、`WECOM_OPS_WEBHOOK`）；每个邮箱可单独开关通知，两个群的目标均可在通知路由中关闭。通知目标同时受邮箱 ACL 约束：未勾选任何角色的 owner-only 邮箱不推送；hr/finance 等受限邮箱也不会把摘要推送到群内。每批通知按消息 ID 哈希幂等，避免同时间、同数量批次碰撞。
- 邮件正文由专用的同源 frame 路由渲染：CID 内嵌图片按需转成 data URL；远程图片默认屏蔽，点击「显示图片」后通过同源图片代理加载（阻止内网地址、限制 8MB/10s、不转发管理员 Cookie）。管理端父页面 CSP 不再放宽，frame 自身 CSP 只允许 `'self' data:`。
- 新同步邮件使用 `keepCidLinks` 保留 `cid:`，避免把图片 base64 直接写进 HTML；历史邮件已内联的 data URL 仍按原样渲染。
- 阿里云管理后台凭据加密入库，仅主管理员 + 每次 TOTP 可查看/更新，所有操作写审计。
- 定时任务：`Sync Email Inboxes`（每分钟）、`Process Email Send Queue`（每分钟）、`Scan Email Attachments`（每 6 小时）、`Repair Email Attachments`（每 6 小时）、`Cleanup Email Data`（每日 05:10，按 `EMAIL_RETENTION_DAYS` / `EMAIL_SEND_JOB_RETENTION_DAYS`）。

## 公司邮件签名

- 统一在公司签名（`/admin/email` →「邮箱管理」→「公司邮件签名」）维护，所有发件邮箱共用；不再支持按邮箱单独签名。
- 与 Co-data 完全一致：HTML 版为 100px Logo + 品牌/官网/联系邮箱/电话/微信/地址（强调色链接），纯文本版为 `--` 分隔的对应文本；`--` 与 `邮箱/电话` 等文案均与 Co-data 对齐。
- Logo 固定使用 `/images/NIHPLOD-logo.png`（与 Co-data 同一文件，SHA256 一致），发信时自动拼接 `SITE_URL` 公网绝对地址。
- 发信时同时发送 HTML 与纯文本；写信页关闭「添加统一签名」或后台关闭「启用公司签名」时不追加。签名不包含 Co-data 的营销邮件外框与退订说明，仅追加签名块。

## 环境变量

见根目录 `.env.example` 的「邮件服务」段落，关键项：

- `EMAIL_CREDENTIALS_ENCRYPTION_KEY`：必填，`openssl rand -hex 32`。
- `EMAIL_ALLOWED_HOST_SUFFIXES`：邮件服务器白名单（默认 `qiye.aliyun.com,mxhichina.com`）。
- `EMAIL_SYNC_BATCH_SIZE` / `EMAIL_INITIAL_SYNC_LIMIT`：每轮/首轮拉取上限。
- `EMAIL_RETENTION_DAYS`：本地缓存保留天数（0 = 永久）。
- `EMAIL_SEND_JOB_RETENTION_DAYS`：已结束发送任务保留天数（默认 30；成功任务附件即时删除，失败任务保留供重试）。
- `EMAIL_CLAMAV_HOST` / `EMAIL_CLAMAV_PORT` / `EMAIL_CLAMAV_TIMEOUT_MS`：可选 ClamAV 扫描；未配置时附件状态为 `SKIPPED`。
- `EMAIL_ATTACHMENT_BLOCK_SCAN_ERROR`：扫描失败是否阻断下载/发送/草稿附件，默认 `true`；`EMAIL_ATTACHMENT_SCAN_LIMIT` 控制每轮补扫数量（默认 30）。
- `EMAIL_ATTACHMENT_REPAIR_LOOKBACK_DAYS` / `EMAIL_ATTACHMENT_REPAIR_LIMIT`：缺失附件修复范围，默认 90 天、每轮 50 个。
- `EMAIL_SYNC_RECONCILE_INTERVAL_MS` / `EMAIL_SYNC_RECONCILE_FLAG_LIMIT`：与服务端对账间隔（默认 1 小时）与 flags 对账邮箱上限（默认 3000 封，超过只做删除清理）。
- `EMAIL_DRAFT_RETENTION_DAYS`：草稿保留天数，默认 180；过期草稿及附件由每日清理任务删除。
- 附件默认写入私有 OSS（`ALI_OSS_PRIVATE_BUCKET`）；单实例应急可设 `ALLOW_LOCAL_EMAIL_STORAGE=true` 写入 `private/email-attachments/`。

## 阿里云企业邮箱准备

1. 在 `https://qiye.aliyun.com/` 为每个邮箱开启 IMAP/SMTP，并生成客户端专用密码（若启用安全设置）。
2. 每个邮箱必须是**独立账号**（邮件组/别名无法 IMAP 登录）。
3. 配置 SPF/DKIM（建议 `include:spf.qiye.aliyun.com`），否则外发邮件容易进入垃圾箱。
4. 服务器需放行出网 TCP 993 / 465。

## 首次配置

1. `npx prisma migrate deploy`（主站；包含邮件多文件夹、附件风险、异步发送队列、邮箱 ACL、草稿/草稿附件、附件扫描、公司签名与同步对账字段）。
2. `npm run db:indexes:apply`（创建邮件正文/主题/发件人 trigram 索引；pg_trgm 缺失时会跳过）。
3. 配置环境变量并 `npm run build && pm2 restart nihplod-app --update-env`。
4. 打开 `/admin/email` →「邮箱管理」→ 新增邮箱（填写地址、密码、IMAP/SMTP，保存后用「测试连接」验证）。
5. 设置默认发件邮箱与公司邮件签名（品牌/Logo/官网/联系/地址/强调色，与 Co-data 完全一致）。
6. 写入 postmaster 管理凭据（二选一）：
   - 页面「阿里云邮箱管理账号 → 更新」：主管理员 + TOTP。
   - 服务器一次性命令：`EMAIL_ADMIN_PASSWORD='...' npm run email:seed-admin`（不写入仓库，不打印明文）。
7. 在 `/admin/notification-routing` 确认 `email.received` 默认投递综合管理群与运营群；每个邮箱可在「邮箱管理」内单独开关通知。
8. 本次图片修复使用同源 frame + 图片代理，无需新增迁移或环境变量；重新构建并重启后生效。历史邮件中已内联的 data URL 不会自动回填，新同步邮件使用 `cid:` 以减小 HTML 体积。

## 病毒扫描（可选）

1. 在邮件服务器安装并启动 `clamav-daemon`，仅监听本机 TCP（例如 `TCPSocket 3310` + `TCPAddr 127.0.0.1`）。
2. 配置 `EMAIL_CLAMAV_HOST=127.0.0.1`、`EMAIL_CLAMAV_PORT=3310`；未配置时附件状态为 `SKIPPED`。
3. 收信附件写入前扫描；`INFECTED` 禁止下载/内联渲染；`ERROR` 显示「扫描失败」，默认也阻断（`EMAIL_ATTACHMENT_BLOCK_SCAN_ERROR=false` 可放行），不会伪报 CLEAN。
4. 扫描受 `EMAIL_CLAMAV_TIMEOUT_MS` 限制；ClamAV 不可用会拖慢同步，建议本机部署并监控。

## 调度

- 进程内：`ENABLE_LOCAL_CRON=true`（单实例）。
- 外部调度：每分钟 `POST /api/cron/run`，body `{"taskName":"sync-email-inboxes"}`、`{"taskName":"process-email-send-queue"}`；附件补扫 `{"taskName":"scan-email-attachments"}`、修复 `{"taskName":"repair-email-attachments"}`；每日清理 `{"taskName":"cleanup-email-data"}`。
- 多实例下 `CronTaskLock` 保证同一任务不并发；手动同步与 cron 同时运行时会跳过正在同步的账号。
- 单账号同步硬超时 `EMAIL_ACCOUNT_SYNC_TIMEOUT_MS`（默认 120s），整轮时间预算 `EMAIL_SYNC_RUN_BUDGET_MS`（默认 240s）；超过预算的账号下一分钟继续，避免大邮箱或慢连接把任务拖成 TIMEOUT。
- 页面「立即同步」是异步任务，接口立即返回 202，页面自动轮询刷新；「测试连接」服务端最长 45 秒。
- 账号级同步互斥同时使用进程内 `globalThis` 集合和数据库租约（`CronTaskLock` 的 `email-sync:<accountId>` 行，TTL 180s）；多实例下也不会同时同步同一账号，进程崩溃后租约自动过期。

## 安全与限制

- 邮件正文在沙箱 iframe 中渲染：禁脚本、默认屏蔽远程图片（可点「显示图片」显式加载）；CID 内联图通过鉴权接口加载，内联附件仅支持栅格图片类型。
- 附件只在私有存储，下载需管理端会话；发信/草稿附件单份 ≤10MB、总计 ≤25MB、最多 10 个；附件邮件入队后请求立即返回，后台 cron 发送。
- 邮箱访问角色在「邮箱管理」内维护；未勾选任何角色时仅 owner 可见。
- ClamAV 检测为 `INFECTED` 的附件禁止下载和内联渲染；`ERROR` 标记「扫描失败」，`SKIPPED` 表示未配置扫描服务。
- 附件修复覆盖 INBOX/SENT/JUNK/TRASH 中带 IMAP UID 的邮件（默认最近 90 天、每轮 50 个）；本地已发送副本无 UID，不在修复范围。
- 发送队列失败自动重试 3 次（指数退避），最终失败可在「发送队列」手动重试；重试复用同一 Message-ID 降低重复投递风险。SMTP 仅接受部分收件人时标记 `PARTIAL` 并显示被拒绝地址，不会自动全量重发；管理员可点击「补发拒绝收件人」，系统复用原附件且仅发送给被拒绝地址，并在 `originalToAddresses` / `originalCcAddresses` / `originalBccAddresses` 中保留原始收件人快照。SMTP 已接收但本地留档失败时标记 `SENT_UNPERSISTED`，点击「修复留档」只重建本地记录，不会再次调用 SMTP。最终失败、部分送达和留档失败都会触发 `email.send_failed` 技术告警，群消息中的邮箱地址与错误文本会脱敏。
- 本地仅缓存最近邮件（首轮默认 200 封）；更早邮件请在阿里云 webmail 查看。
- 单个附件超过 `EMAIL_ATTACHMENT_MAX_BYTES`（默认 15MB）不会保存到本地，详情页会列出未同步的附件名并引导到阿里云 webmail 查看。
- 发件队列为 at-least-once：SMTP 已接收但任务状态落库前进程崩溃/超时，重试可能重复发送。
- 同步范围：INBOX 每轮同步；Sent / Junk / Trash 每轮挑选最久未同步的一个，可在页面文件夹切换查看。
- 搜索覆盖主题、发件人、正文（正文使用 Postgres `ILIKE`；建议执行 `npm run db:indexes:apply` 创建 trigram 索引）。
- 已发送副本优先本地保存；回写阿里云「已发送」为 best-effort。
- 密码、邮件正文不写日志；凭据查看/更新、发信、账号变更均写审计。
- 密钥轮换：新密钥写入 `EMAIL_CREDENTIALS_ENCRYPTION_KEY`，旧密钥写入 `EMAIL_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS`，重启后旧凭据仍可解密；重新保存所有邮箱密码和管理凭据后可移除旧密钥。
