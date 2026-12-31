# 护肤顾问图片消息（主站）

## 能力

- 会员权益：REGULAR 无顾问；SILVER / GOLD 仅 AI 顾问；DIAMOND 额外拥有“人工专属护肤顾问”转人工权益（工作日 10:30–18:00；非服务时间可留言，下个服务时段处理）。
- 用户 / 客服均可发送图片：JPG / PNG / WebP，单条 1 张，≤5MB，服务端压缩为 WebP（最长边 1600px）。
- AI 看图：用户图片在 `AI_ACTIVE` / `CLOSED` 且额度未用尽时，主站把图片 data URL 传给 AI 服务
  `POST /api/internal/advisor/chat`；AI 成功回复后消耗 1 次额度。
- 每日 AI 看图额度：`ADVISOR_AI_IMAGE_DAILY_LIMIT`（默认 5，Asia/Shanghai 自然日）。
- 额度用尽：图片照常落库，会话自动转 `HUMAN_REQUESTED` 并通知客服，不调用 AI。
- 人工接待中的图片直接进工作台，不占 AI 额度。
- 防滥用：上传限流 + `ADVISOR_CHAT_IMAGE_ABUSE_DAILY_LIMIT`（默认 100，非产品额度）。
- 容量保护：`ADVISOR_CHAT_IMAGE_TOTAL_COUNT`（默认 500 张/用户）与
  `ADVISOR_CHAT_IMAGE_TOTAL_BYTES`（默认 500MB/用户），在用户级 advisory lock 内校验。
- 文本容量：`ADVISOR_CHAT_TEXT_DAILY_LIMIT`（默认 300 条/天）、
  `ADVISOR_CHAT_MAX_MESSAGES`（默认 5000 条/会话）；只限制进入 AI 的消息，转人工不受限。
- AI 失败/超时/文本日限额：`ADVISOR_CHAT_AUTO_HANDOFF_ON_AI_FAILURE`（默认 true）自动转人工并通知。
- 产品卡片：AI 仅在商品上下文真正注入且通过 `[商品: ID]` 或正文产品名选中后生成；客服也可以在管理端搜索已上架产品并手动发送卡片（每消息最多 3 个）。卡片数据由服务端回查安全字段，主站再次校验产品 ID、图片、价格和购买平台后落库；用户端不解析模型原始文本。
- 人工排队：`ADVISOR_ADMIN_ACTIVE_LIMIT`（默认 5）限制每客服并行接待；`ADVISOR_QUEUE_STRICT_FIFO`（默认 true）要求按转人工时间接待；用户端返回 `queuePosition`。
- 人工服务时间：`ADVISOR_HUMAN_SERVICE_START/END/WEEKDAYS/TIMEZONE`，并支持 `ADVISOR_HUMAN_SERVICE_HOLIDAYS` 与 `ADVISOR_HUMAN_SERVICE_WORKDAY_OVERRIDES`（逗号分隔 YYYY-MM-DD）。

## 存储

- 私有 OSS（`ALI_OSS_PRIVATE_BUCKET`）优先；未配置时本地 `private/chat-images/<userId>/<uuid>.webp`，
  生产需显式 `ALLOW_LOCAL_CHAT_MEDIA_STORAGE=true`。
- 图片不进入 `public/uploads`，接口只返回附件 id + 短时签名 URL。
- HTTP：`GET /api/advisor/chat/media/<attachmentId>?exp=&sig=`，签名由 `JWT_ACCESS_SECRET` 派生，URL 使用
  10 分钟时间桶，轮询期间保持稳定。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/advisor/chat/upload` | 用户上传（multipart `file`），返回 `attachment { id,width,height }` |
| POST | `/api/admin/customer-service/upload` | 客服上传（multipart `file` + `conversationId`） |
| POST | `/api/advisor/chat/messages` | `content` 与 `attachmentId` 至少一个；图片消息 AI 看图或额度用尽转人工 |
| POST | `/api/admin/customer-service/conversations/[id]/messages` | 客服回复，可带 `attachmentId` + `clientMessageId` |
| GET | `/api/advisor/chat/media/[attachmentId]` | 短时签名图片访问 |
| POST | `/api/advisor/chat/media/[attachmentId]/renew` | 用户重新签发自己的附件 URL |
| GET | `/api/admin/customer-service/attachments/[attachmentId]/renew` | 管理员重新签发附件 URL |

消息序列化新增：

```json
"attachments": [
  { "id": "att_xxx", "type": "image", "url": "/api/advisor/chat/media/...?exp=&sig=", "width": 1200, "height": 900 }
]
```

## 生命周期

- 上传后为 `PENDING`；消息发送时在同一事务内绑定为 `ATTACHED`，防重复/越权。
- 未发送的 `PENDING` 附件由 cron「Purge Pending Chat Media」按小时、每批 500 清理。
- 清理顺序统一为：事务内删 DB 行并写 `MediaDeletionTask`，提交后再删文件；
  避免“会话还在但图片没了”和清理/发送并发导致断图。
- 90 天会话保留（`ADVISOR_CHAT_RETENTION_DAYS`）：按批 `FOR UPDATE SKIP LOCKED` 锁定后删除。
- 顾问画像（自最近一次更新起）与 AI 同意记录 365 天保留（`ADVISOR_PROFILE_RETENTION_DAYS`）；AI 同意记录到期后需重新确认。
- 账号注销：附件 DB 行和 media task 进入最终事务，文件异步删除。
- 会话状态由 `stateVersion` CAS 管理；迟到 AI 回复会整体回滚。
- 管理端消息支持 `clientMessageId` 幂等；同一会话由 `assignedAdminId` 接待 lease 保护。
- 图片签名 URL 过期时，客户端可调用 renew 接口重新签发；不再只依赖最近消息刷新。
- AI 处理说明：`ADVISOR_AI_CONSENT_VERSION` 已升级，明确图片会发送给第三方 AI；存量用户需重新确认。

## 部署

1. 主站执行迁移：
   ```bash
   npm run db:deploy
   npm run support:reconcile-unread   # 可选：重算历史未读数
   ```
2. 建议在 `.env` 确认/设置：
   ```bash
   ADVISOR_CHAT_AUTO_HANDOFF_ON_AI_FAILURE=true
   ADVISOR_HUMAN_SERVICE_START=10:30
   ADVISOR_HUMAN_SERVICE_END=18:00
   ADVISOR_HUMAN_SERVICE_WEEKDAYS=1-5
   ADVISOR_HUMAN_SERVICE_TIMEZONE=Asia/Shanghai
   ADVISOR_CHAT_TEXT_DAILY_LIMIT=300
   ADVISOR_CHAT_MAX_MESSAGES=5000
   ADVISOR_CHAT_IMAGE_TOTAL_COUNT=500
   ADVISOR_CHAT_IMAGE_TOTAL_BYTES=524288000
   ```
3. 主站、Skin 分别构建发布；小程序发布新版本以启用旧图片 renew。
4. 迁移只新增列/索引，不回滚旧数据；`stateVersion` 默认 0，无需回填。
