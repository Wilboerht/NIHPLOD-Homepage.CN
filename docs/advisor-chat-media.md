# 护肤顾问图片消息（主站）

## 能力

- 用户 / 客服均可发送图片：JPG / PNG / WebP，单条 1 张，≤5MB，服务端压缩为 WebP（最长边 1600px）。
- AI 看图：用户图片在 `AI_ACTIVE` / `CLOSED` 且额度未用尽时，主站把图片 data URL 传给 AI 服务
  `POST /api/internal/advisor/chat`；AI 成功回复后消耗 1 次额度。
- 每日 AI 看图额度：`ADVISOR_AI_IMAGE_DAILY_LIMIT`（默认 5，Asia/Shanghai 自然日）。
- 额度用尽：图片照常落库，会话自动转 `HUMAN_REQUESTED` 并通知客服，不调用 AI。
- 人工接待中的图片直接进工作台，不占 AI 额度。
- 防滥用：上传限流 + `ADVISOR_CHAT_IMAGE_ABUSE_DAILY_LIMIT`（默认 100，非产品额度）。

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
| POST | `/api/admin/customer-service/conversations/[id]/messages` | 客服回复，可带 `attachmentId` |
| GET | `/api/advisor/chat/media/[attachmentId]` | 短时签名图片访问 |

消息序列化新增：

```json
"attachments": [
  { "id": "att_xxx", "type": "image", "url": "/api/advisor/chat/media/...?exp=&sig=", "width": 1200, "height": 900 }
]
```

## 生命周期

- 上传后为 `PENDING`；消息发送时在同一事务内绑定为 `ATTACHED`，防重复/越权。
- 未发送的 `PENDING` 附件由 cron「Purge Pending Chat Media」在 24h 后清理。
- 90 天会话保留（`ADVISOR_CHAT_RETENTION_DAYS`）：删除会话前先删除图片文件。
- 账号注销：删除该用户全部图片文件与记录后再删会话。
- AI 处理说明：`ADVISOR_AI_CONSENT_VERSION` 已升级，明确图片会发送给第三方 AI；存量用户需重新确认。
