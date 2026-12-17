# 测肤子站监控：周期、阈值与告警

本文记录主站控制中台「测肤子站」与子站内部接口的监控契约。修改任一侧前先阅读。

## 1. 内部接口

### `GET /api/internal/admin/analytics?days=7|30|90`

子站返回（`data`）：

```ts
{
  periodDays: 7 | 30 | 90;
  funnel: {
    days: number;
    totalSessions: number;
    reportCompleted: number;
    resultViewed: number;
    reportCompletionRate: number;
    previous?: { totalSessions; reportCompleted; resultViewed; reportCompletionRate };
  } | null;
  reportQuality: {
    days: number;
    totalReports: number;
    aiNarrative: number;
    fallback: number;
    fallbackRate: number;
    avgDurationMs: number;
    previous?: { totalReports; aiNarrative; fallback; fallbackRate; avgDurationMs };
  } | null;
  aiCosts: {
    period: string;
    days: number;
    totalCost: number;
    totalCalls: number;
    failedCalls: number;
    successRate: number;
    avgDurationMs: number;
    previous?: { ...同当前周期 };
  } | null;
  thresholds: {
    fallbackRatePercent: number;
    aiSuccessRatePercent: number;
  };
  failed: Array<"funnel" | "reportQuality" | "aiCosts">;
  generatedAt: string;
}
```

- 单个板块失败返回 `null`，其余板块继续返回。
- 上一周期失败时当前板块仍返回，只是不带 `previous`。
- 主站 BFF `/api/admin/subsites/advisor/analytics` 透传 `days`，不缓存。
- 主站对旧子站兼容：缺少 `previous` 隐藏环比；缺少 `thresholds` 使用默认值；周期不一致时页面提示并继续展示子站实际周期。

### `GET /api/internal/admin/dashboard`

`health` 额外包含：

```ts
thresholds: { budgetWarningPercent: number };
queues?: {
  general: QueueStats;
  vision: QueueStats;
  analysis: QueueStats;
};
cacheMode?: "redis" | "memory";
```

`QueueStats` 字段：`queueLength` / `runningCount` / `maxConcurrent` / `estimatedWaitSeconds` / `isBusy`。

### 最近兜底报告

`reportQuality.recentFallbacks` 返回最多 5 条 `{ sessionId, userId, createdAt, fallbackReason }`（不含姓名/手机）。

- 主站 BFF 仅对同时具备 `users:read` + `advisor:report:read` 的管理员返回该字段；
- 主站页面在分析摘要操作区以「最近兜底 N 条」计数入口折叠展示，展开后链接到 `/admin/subsites/advisor/reports/[sessionId]?userId=...`；
- 报告详情复用现有 `/api/admin/users/[id]/advisor/reports/[sessionId]`（`advisor_report_view` 审计），页面规则为 `users:read + advisor:report:read`。

## 2. 阈值配置（子站）

| 环境变量                               | 默认 | 用途                                              |
| -------------------------------------- | ---- | ------------------------------------------------- |
| `AI_BUDGET_WARNING_PERCENT`            | 80   | 日/月预算达到该比例标记 warning，并驱动主站健康卡 |
| `ADVISOR_REPORT_FALLBACK_WARN_PERCENT` | 10   | 规则兜底率超过该值标记「兜底偏高」并告警          |
| `ADVISOR_AI_SUCCESS_WARN_PERCENT`      | 95   | AI 调用成功率低于该值标记「成功率偏低」并告警     |

阈值由子站返回给主站，页面与告警使用同一口径，避免前后端各写一份。

## 3. 主站健康告警

- cron 任务：`Advisor Health Alert`，`*/30 * * * *`；也可在「定时任务」页手动触发。
- 扫描 dashboard + analytics（30 天），聚合以下问题后发送一条企业微信技术告警群告警：
  - health critical/warning、预算耗尽、日/月预算超阈值、熔断；
  - 规则兜底率超阈值、AI 成功率低于阈值；
  - 子站概览/分析接口不可用或返回结构异常（`NOT_CONFIGURED` 跳过，避免本地误报）。
- 告警通过 `notifyWithCooldown` 去重，默认冷却 6 小时；`ADVISOR_ALERT_ENABLED=false` 可停用，`ADVISOR_ALERT_COOLDOWN_MINUTES` 可调。
- 告警包含管理端链接：`{SITE_URL}/admin/subsites/advisor`。
- 主站调用测肤内部接口返回 `UNAUTHORIZED` 时，立即向技术告警群发送「测肤子站内部鉴权失败」（1 小时冷却去重，包含接口与时排查提示）。
- 产品同步（保存后后台同步、手动同步、每日脚本）失败时向技术告警群发送「测肤产品同步失败」（30 分钟冷却去重，包含触发来源、错误码与产品数量）；禁用、dry-run 与 `SYNC_IN_PROGRESS` 不告警。
- 每次实际触发告警会 best-effort 写入审计日志 `admin_alert_sent`；「告警历史」页 `/admin/alerts`（`audit:read`）读取该记录，仪表盘系统告警仍展示当前未处理异常。

## 4. 页面行为

- 分析摘要周期写入 URL `?days=7|30|90`；切换周期、刷新、导出均使用当前周期。
- 概览自动刷新由页面统一维护 `nextRefreshAt`：首次成功、轮询、手动刷新、重新开启时更新，倒计时与实际轮询一致；页面隐藏时暂停，恢复可见且数据过期时立即补刷。
- 分析摘要按需刷新；页头「刷新全部」同时刷新两块。
- 刷新失败或上游降级保留上次快照，页内显示数据时间；恢复后清除。
- 分析摘要支持导出 CSV（当前/上期/变化/阈值/生成时间），不包含用户 PII。
- 子站 AI 成本页每日费用图跟随所选周期（今日/7/30/90 天，全部最多展示近 90 天）。

## 5. 发布顺序

1. 先发布子站（周期、上一周期、阈值、queues）。
2. 再发布主站（BFF、页面、告警 cron）。
3. 旧子站兼容：主站可运行，但无环比、使用默认阈值；7/90 天不可用时页面会提示实际周期。

## 6. 验证

```bash
# 主站
npx tsc --noEmit
npm run lint
npx vitest run
npm run check:admin-tokens

# 子站
npm run typecheck
npm run lint
npm run colors:check
npm test
```
