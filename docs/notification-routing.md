# 企业微信通知路由

管理页：`/admin/notification-routing`（需要 `notifications:read`）

## 原则

- Webhook 地址是密钥，只来自环境变量 `WECOM_BOT_WEBHOOK`、`WECOM_OPS_WEBHOOK`、`WECOM_JOBS_WEBHOOK`、`WECOM_ALERTS_WEBHOOK`；控制页只返回是否配置，不能查看或编辑 URL。
- 事件定义和默认目标在 `src/lib/wecom-events.ts`，数据库只保存事件/目标覆盖。
- 只允许开启/关闭事件已有的目标；审计日报已明确允许综合管理群，其余审计/系统事件仍不可新增到综合管理群。
- 综合管理群只接收留言、BA 打假举报、BA 证书待审核/核发/生效/到期、审批关键节点、运营日报、审计日报与共享邮箱新邮件；积分申请、兑换申请、客服转人工等运营类通知默认进运营群；系统告警、其他安全审计、技术失败默认进入技术告警群，不进入综合管理群。
- BA 打假举报通知与主站留言共用同一通知目标（综合管理群 + 运营群），便于客服回访；BA 证书相关通知（待审核/核发/生效/到期）只允许投递综合管理群，运营群不可配置接收；历史 Outbox 中指向运营群的 BA 证书记录会跳过。
- 数据库读取失败时回退默认路由，避免故障静默安全告警。

## 权限

- 查看：`notifications:read`
- 修改运营群/招聘群/技术告警群：`notifications:write` + step-up 二次验证
- 修改综合管理群：仅 `owner` + step-up 二次验证
- 安全/审批事件的综合管理群：仅 `owner` + 一次性 TOTP + 填写原因，且只能临时静音，最长 24 小时；不允许永久关闭。
- 系统告警、其他安全审计默认不允许投递综合管理群；审计日报是例外，默认投递综合管理群。

所有修改写入 `wecom_route_update` 审计；测试发送写入 `wecom_route_test`。综合管理群的测试发送仅 `owner` 可操作。

## 事件与默认目标

事件 key 采用稳定的点号命名，例如：

- `ba.complaint`（与主站留言同目标）、`ba.certificate.pending_review`、`ba.certificate.issued`、`ba.certificate.expiry`、`ba.certificate.scan_failed`、`ba.complaint.dead_letter`、`ba.complaint.dead_letter_scan_failed`
- `cron.failure`、`outbox.dead`
- `approval.requested`、`audit.high_risk`
- `support.handoff`
- `job.application`、`job.pending_reminder`（招聘群实时投递与仅在有超时待办/今日面试时的待办提醒）
- `email.received`（共享邮箱新邮件；默认综合管理群与运营群，可在邮箱管理中按邮箱收窄目标）
- `email.send_failed`（邮件最终失败或部分送达；默认技术告警群）

默认目标按业务分组：

- 综合管理群：留言、BA 打假举报、BA 证书待审核、审批关键节点、运营日报（含招聘汇总数字，无招聘数据时隐藏）、审计日报、共享邮箱新邮件。
- 运营群：积分申请、兑换申请、客服转人工、运营提醒、共享邮箱、运营日报、BA 打假举报（与主站留言一起供客服回访；不接收 BA 证书通知）。
- 招聘群：求职申请、招聘待办提醒（仅当存在超过 24 小时未处理申请或今日待面试时发送，不发送每日日报）。
- 技术告警群：系统告警、安全审计、测肤子站健康告警、测肤内部鉴权失败、测肤产品同步失败、BA 扫描失败、BA 举报通知死信、审批技术失败。
- BA 证书待审核：新提报或修改后重新提交待审时默认投递综合管理群，不允许开启运营群；BA 工作台提报会通过 `/api/internal/ba/certificate-submitted` 回调主站，复用同一事件路由。
- 审计日报：默认综合管理群，也可在路由中额外开启技术告警群。
- 仅站内、不主动发企业微信：`audit.pending_backlog`、`audit.retention_eligible`、`audit.retention_result`；需要时可单独开启技术告警群。
- 技术告警群未配置 `WECOM_ALERTS_WEBHOOK` 时，系统告警/安全审计只会出现在管理端站内告警，不会回到综合管理群。
- 技术告警群不能与综合管理群使用同一个 webhook；相同会被视为未配置，避免系统告警回流。
- 运营群/招聘群未配置时，对应通知也不会回退到综合管理群。

## 临时静音

`WecomRouteOverride.mutedUntil` 仅用于仍允许投递综合管理群的 critical 事件（如审批）的临时静音：

- 未到期：该事件暂停投递综合管理群；
- 到期：resolver 自动恢复默认开启，无需 cron 清理；
- 非 critical 事件通过 `enabled=false` 关闭；critical main 的永久关闭会被 resolver 忽略；
- 系统告警、其他安全审计不允许投递综合管理群，历史覆盖项会被 resolver 忽略；审计日报默认投递综合管理群。

历史无 target 的 WeCom Outbox 记录：payload 带 `eventKey` 的会按当前事件路由重新解析；没有 `eventKey` 的旧记录才按 `wecomType` 旧规则发送。

所有带 target 的重试记录也会重新检查当前路由：永久关闭后转为 `SKIPPED`；临时静音期间保持 `PENDING`，到 `mutedUntil` 后再投递，且静音不消耗重试次数。

`outbox.dead` 元告警自身进入 DEAD 时不会再次触发死信告警，避免技术告警群故障形成递归死信链。事务通知 DEAD 或已到计划发送时间且超过 30 分钟未完成会进入管理端统一系统告警；邮件 `FAILED` / `PARTIAL` / `SENT_UNPERSISTED` 同样纳入系统告警。

通知流水使用 `NotificationDeliveryProjection` 长期投影，按事件分组聚合并直接在数据库筛选/分页，不再扫描全部审计日志。投影只保存幂等键、分组、渠道、事件类型、状态和错误，不含正文或收件人；Outbox 清理不会改变历史终态。`skipped`（未订阅/配置缺失/永久错误/人工丢弃）与 `suppressed`（路由静音）分别展示。普通终态默认保留 180 天，含手机号、邮箱、健康摘要等敏感终态由 `NOTIFICATION_SENSITIVE_OUTBOX_RETENTION_DAYS` 独立控制，默认 7 天。

## 缓存

读取覆盖使用模块级短缓存（TTL 30 秒）；路由修改后调用 `invalidateWecomRoutingCache()` 主动失效。多实例环境下其他实例最多有 30 秒缓存兜底。

## 部署

1. 执行 `npx prisma migrate deploy`（主站；BA 不执行）。当前迁移包含邮件结构化拒绝收件人与原始地址快照、Webhook/Backchannel 补偿事件唯一键，以及长期 `NotificationDeliveryProjection`；历史空事件键保持兼容，现有 Outbox 会回填投影。
2. `npm run build`。
3. `pm2 restart nihplod-app --update-env`。
4. 打开 `/admin/notification-routing` 检查目标配置，按目标发送测试消息。
5. 系统/安全审计告警需要技术告警群时，配置 `WECOM_ALERTS_WEBHOOK` 并重启；未配置时这些事件只保留站内告警。
