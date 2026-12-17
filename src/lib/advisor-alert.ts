import { advisorRequest } from "@/lib/advisor-internal";
import { advisorAnalyticsSchema, advisorDashboardSchema } from "@/lib/advisor-internal-schema";
import { notifyWithCooldown } from "@/lib/alert-notify";
import { SITE_URL } from "@/lib/site-url";
import { apiConsole } from "@/lib/logger";

const DASHBOARD_PATH = "/api/internal/admin/dashboard";
const ANALYTICS_PATH = "/api/internal/admin/analytics";
const ALERT_PERIOD_DAYS = 30;
const DEFAULT_BUDGET_WARNING_PERCENT = 80;
const DEFAULT_FALLBACK_RATE_PERCENT = 10;
const DEFAULT_SUCCESS_RATE_PERCENT = 95;
const DEFAULT_COOLDOWN_MINUTES = 360;

export interface AdvisorAlertScanResult {
  enabled: boolean;
  issues: string[];
  alerted: boolean;
}

function alertEnabled(): boolean {
  const raw = process.env.ADVISOR_ALERT_ENABLED;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
}

function cooldownMs(): number {
  const raw = Number(process.env.ADVISOR_ALERT_COOLDOWN_MINUTES);
  const minutes = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_COOLDOWN_MINUTES;
  return minutes * 60 * 1000;
}

function nowText(): string {
  return new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

async function getDashboardIssues(issues: string[]): Promise<void> {
  const result = await advisorRequest<{ success?: boolean; data?: unknown }>(DASHBOARD_PATH, {
    timeoutMs: 8000,
  });
  if (!result.ok) {
    if (result.code === "NOT_CONFIGURED") {
      apiConsole.warn("[AdvisorAlert] 子站概览未配置，跳过告警");
      return;
    }
    // UNAUTHORIZED 由 advisorRequest 统一发专门的内部鉴权失败告警，避免重复汇总
    if (result.code === "UNAUTHORIZED") return;
    issues.push(`概览接口不可用：${result.code}/${result.status}`);
    return;
  }

  const parsed = advisorDashboardSchema.safeParse(result.data?.data);
  if (!parsed.success) {
    issues.push("概览数据结构异常，无法判断健康状态");
    return;
  }

  const health = parsed.data.health;
  if (!health) {
    issues.push("AI 健康数据不可用");
    return;
  }
  const budgetWarningPercent =
    health.thresholds?.budgetWarningPercent ?? DEFAULT_BUDGET_WARNING_PERCENT;

  if (health.status === "critical") {
    issues.push("AI 健康状态：异常");
  } else if (health.status === "warning") {
    issues.push("AI 健康状态：注意");
  }
  if (health.exhausted) {
    issues.push(`AI 预算已耗尽${health.exhaustedReason ? `：${health.exhaustedReason}` : ""}`);
  }
  if (health.dailyUsagePercent >= 100) {
    issues.push(`日预算已打满：${formatPercent(health.dailyUsagePercent)}`);
  } else if (health.dailyUsagePercent >= budgetWarningPercent) {
    issues.push(
      `日预算使用率偏高：${formatPercent(health.dailyUsagePercent)}（阈值 ${budgetWarningPercent}%）`
    );
  }
  if (health.monthlyUsagePercent >= 100) {
    issues.push(`月预算已打满：${formatPercent(health.monthlyUsagePercent)}`);
  } else if (health.monthlyUsagePercent >= budgetWarningPercent) {
    issues.push(
      `月预算使用率偏高：${formatPercent(health.monthlyUsagePercent)}（阈值 ${budgetWarningPercent}%）`
    );
  }

  for (const circuit of health.circuits) {
    if (circuit.isBlocked || circuit.state === "open") {
      issues.push(`熔断器 ${circuit.service} 已熔断`);
    } else if (circuit.failureCount > 0 || circuit.state !== "closed") {
      issues.push(
        `熔断器 ${circuit.service} 异常：${circuit.failureCount} 次失败 / ${circuit.state}`
      );
    }
  }
}

async function getAnalyticsIssues(issues: string[]): Promise<void> {
  const result = await advisorRequest<{ success?: boolean; data?: unknown }>(ANALYTICS_PATH, {
    timeoutMs: 10000,
    query: { days: ALERT_PERIOD_DAYS },
  });
  if (!result.ok) {
    if (result.code === "NOT_CONFIGURED") {
      apiConsole.warn("[AdvisorAlert] 子站分析接口未配置，跳过告警");
      return;
    }
    // UNAUTHORIZED 由 advisorRequest 统一发专门的内部鉴权失败告警，避免重复汇总
    if (result.code === "UNAUTHORIZED") return;
    issues.push(`分析接口不可用：${result.code}/${result.status}`);
    return;
  }

  const parsed = advisorAnalyticsSchema.safeParse(result.data?.data);
  if (!parsed.success) {
    issues.push("分析数据结构异常，无法判断兜底率/成功率");
    return;
  }
  const { reportQuality, aiCosts, thresholds, failed } = parsed.data;
  if (failed.length > 0) {
    issues.push(`分析板块不可用：${failed.join(", ")}`);
  }
  const fallbackThreshold = thresholds?.fallbackRatePercent ?? DEFAULT_FALLBACK_RATE_PERCENT;
  const successThreshold = thresholds?.aiSuccessRatePercent ?? DEFAULT_SUCCESS_RATE_PERCENT;

  if (reportQuality && reportQuality.fallbackRate > fallbackThreshold) {
    issues.push(
      `规则兜底率偏高：${formatPercent(reportQuality.fallbackRate)}（阈值 ${fallbackThreshold}%）`
    );
  }
  if (aiCosts && aiCosts.successRate < successThreshold) {
    issues.push(
      `AI 调用成功率偏低：${formatPercent(aiCosts.successRate)}（阈值 ${successThreshold}%）`
    );
  }
}

/**
 * 测肤子站健康告警扫描：供 cron 每 30 分钟调用。
 * 复用主站内部 API 客户端与现有企业微信告警去重设施；上游失败不抛异常。
 */
export async function scanAdvisorAlerts(): Promise<AdvisorAlertScanResult> {
  if (!alertEnabled()) {
    return { enabled: false, issues: [], alerted: false };
  }

  const issues: string[] = [];
  try {
    await Promise.all([getDashboardIssues(issues), getAnalyticsIssues(issues)]);
  } catch (error) {
    apiConsole.warn("[AdvisorAlert] 告警扫描异常", error);
    issues.push(`告警扫描异常：${error instanceof Error ? error.message : String(error)}`);
  }

  if (issues.length === 0) {
    return { enabled: true, issues: [], alerted: false };
  }

  notifyWithCooldown({
    eventKey: "advisor.health",
    ruleKey: "advisor-health",
    count: issues.length,
    cooldownMs: cooldownMs(),
    type: "admin",
    title: "测肤子站健康告警",
    lines: [
      ...issues.map((issue) => `- ${issue}`),
      "",
      "- 阈值由测肤子站下发，主站按返回结果判断",
      `- 管理端：${SITE_URL}/admin/subsites/advisor`,
      `- 检查时间：${nowText()}`,
    ],
  });

  return { enabled: true, issues, alerted: true };
}
