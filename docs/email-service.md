# 邮件服务（共享邮箱收发）

管理页：`/admin/email`（需要 `email:read`；发信需要 `email:write`；邮箱管理需要 `email:accounts:write`；管理员凭据仅 owner 可见）。

## 能力

- 多个阿里云企业邮箱独立账号（IMAP 收信 / SMTP 发信），默认发件 `service@nihplod.cn`。
- 收件箱、已发送本地副本、附件私有存储与鉴权下载、快速回复、完整写信（收件人/抄送/密送/附件/签名）。
- 新邮件通过既有企业微信通知 Outbox 推送；每个邮箱可单独开关通知并选择目标群（综合管理群/运营群）。
- 阿里云管理后台凭据加密入库，仅主管理员 + 每次 TOTP 可查看/更新，所有操作写审计。
- 定时任务：`Sync Email Inboxes`（每分钟）、`Cleanup Email Data`（每日 05:10，按 `EMAIL_RETENTION_DAYS`）。

## 环境变量

见根目录 `.env.example` 的「邮件服务」段落，关键项：

- `EMAIL_CREDENTIALS_ENCRYPTION_KEY`：必填，`openssl rand -hex 32`。
- `EMAIL_ALLOWED_HOST_SUFFIXES`：邮件服务器白名单（默认 `qiye.aliyun.com,mxhichina.com`）。
- `EMAIL_SYNC_BATCH_SIZE` / `EMAIL_INITIAL_SYNC_LIMIT`：每轮/首轮拉取上限。
- `EMAIL_RETENTION_DAYS`：本地缓存保留天数（0 = 永久）。
- 附件默认写入私有 OSS（`ALI_OSS_PRIVATE_BUCKET`）；单实例应急可设 `ALLOW_LOCAL_EMAIL_STORAGE=true` 写入 `private/email-attachments/`。

## 阿里云企业邮箱准备

1. 在 `https://qiye.aliyun.com/` 为每个邮箱开启 IMAP/SMTP，并生成客户端专用密码（若启用安全设置）。
2. 每个邮箱必须是**独立账号**（邮件组/别名无法 IMAP 登录）。
3. 配置 SPF/DKIM（建议 `include:spf.qiye.aliyun.com`），否则外发邮件容易进入垃圾箱。
4. 服务器需放行出网 TCP 993 / 465。

## 首次配置

1. `npx prisma migrate deploy`（主站）。
2. 配置环境变量并 `npm run build && pm2 restart nihplod-app --update-env`。
3. 打开 `/admin/email` →「邮箱管理」→ 新增邮箱（填写地址、密码、IMAP/SMTP，保存后用「测试连接」验证）。
4. 设置默认发件邮箱与统一签名。
5. 写入 postmaster 管理凭据（二选一）：
   - 页面「阿里云邮箱管理账号 → 更新」：主管理员 + TOTP。
   - 服务器一次性命令：`EMAIL_ADMIN_PASSWORD='...' npm run email:seed-admin`（不写入仓库，不打印明文）。
6. 在 `/admin/notification-routing` 确认 `email.received` 的目标群；每个邮箱可在「邮箱管理」内单独开关通知与目标。

## 调度

- 进程内：`ENABLE_LOCAL_CRON=true`（单实例）。
- 外部调度：每分钟 `POST /api/cron/run`，body `{"taskName":"sync-email-inboxes"}`；每日清理使用 `{"taskName":"cleanup-email-data"}`。
- 多实例下 `CronTaskLock` 保证同一任务不并发；手动同步与 cron 同时运行时会跳过正在同步的账号。
- 单账号同步硬超时 `EMAIL_ACCOUNT_SYNC_TIMEOUT_MS`（默认 120s），整轮时间预算 `EMAIL_SYNC_RUN_BUDGET_MS`（默认 240s）；超过预算的账号下一分钟继续，避免大邮箱或慢连接把任务拖成 TIMEOUT。

## 安全与限制

- 邮件正文在沙箱 iframe 中渲染：禁脚本、默认屏蔽远程图片；CID 内联图通过鉴权接口加载。
- 附件只在私有存储，下载需管理端会话；发信附件单份 ≤10MB、总计 ≤25MB、最多 10 个。
- 本地仅缓存最近邮件（首轮默认 200 封）；更早邮件请在阿里云 webmail 查看。
- 已发送副本优先本地保存；回写阿里云「已发送」为 best-effort。
- 密码、邮件正文不写日志；凭据查看/更新、发信、账号变更均写审计。
