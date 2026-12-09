# 企业微信通知路由

管理页：`/admin/notification-routing`（需要 `notifications:read`）

## 原则

- Webhook 地址是密钥，只来自环境变量 `WECOM_BOT_WEBHOOK`、`WECOM_OPS_WEBHOOK`、`WECOM_JOBS_WEBHOOK`；控制页只返回是否配置，不能查看或编辑 URL。
- 事件定义和默认目标在 `src/lib/wecom-events.ts`，数据库只保存事件/目标覆盖。
- 首版只允许开启/关闭事件已有的目标，避免把审批、审计等敏感事件新增到未授权群。
- 数据库读取失败时回退默认路由，避免故障静默安全告警。

## 权限

- 查看：`notifications:read`
- 修改运营群/招聘群：`notifications:write` + step-up 二次验证
- 修改综合管理群：仅 `owner` + step-up 二次验证
- 安全/审批/系统告警的综合管理群：仅 `owner` + 一次性 TOTP + 填写原因，且只能临时静音，最长 24 小时；不允许永久关闭。

所有修改写入 `wecom_route_update` 审计；测试发送写入 `wecom_route_test`。综合管理群的测试发送仅 `owner` 可操作。

## 事件与默认目标

事件 key 采用稳定的点号命名，例如：

- `ba.certificate.expiry`、`ba.certificate.scan_failed`
- `cron.failure`、`outbox.dead`
- `approval.requested`、`audit.high_risk`
- `support.handoff`
- `email.received`（共享邮箱新邮件；默认仅综合管理群，可在邮箱管理中按邮箱收窄目标）

默认目标与旧行为一致：

- 留言、积分申请、兑换申请、BA、运营提醒、客服转人工：`main + ops`
- 求职申请：`main + jobs`
- 审批、系统、审计：`main`

## 临时静音

`WecomRouteOverride.mutedUntil` 仅用于 critical main 的临时静音：

- 未到期：该事件暂停投递综合管理群；
- 到期：resolver 自动恢复默认开启，无需 cron 清理；
- 非 critical 事件通过 `enabled=false` 关闭；critical main 的永久关闭会被 resolver 忽略。

历史无 target 的 WeCom Outbox 记录：payload 带 `eventKey` 的会按当前事件路由重新解析；没有 `eventKey` 的旧记录才按 `wecomType` 旧规则发送。

## 缓存

读取覆盖使用模块级短缓存（TTL 30 秒）；路由修改后调用 `invalidateWecomRoutingCache()` 主动失效。多实例环境下其他实例最多有 30 秒缓存兜底。

## 部署

1. 执行 `npx prisma migrate deploy`（主站；BA 不执行）。
2. `npm run build`。
3. `pm2 restart nihplod-app --update-env`。
4. 打开 `/admin/notification-routing` 检查目标配置，按目标发送测试消息。
