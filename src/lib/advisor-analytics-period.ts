export const ADVISOR_ANALYTICS_PERIODS = [7, 30, 90] as const;

export type AdvisorAnalyticsPeriod = (typeof ADVISOR_ANALYTICS_PERIODS)[number];

export const DEFAULT_ADVISOR_ANALYTICS_PERIOD: AdvisorAnalyticsPeriod = 30;

export function isAdvisorAnalyticsPeriod(value: number): value is AdvisorAnalyticsPeriod {
  return (ADVISOR_ANALYTICS_PERIODS as readonly number[]).includes(value);
}

/** 空值回退默认周期；非法值返回 null（BFF 用于 400）。 */
export function parseAdvisorAnalyticsPeriod(
  value: string | null | undefined
): AdvisorAnalyticsPeriod | null {
  if (value === null || value === undefined || value === "") {
    return DEFAULT_ADVISOR_ANALYTICS_PERIOD;
  }
  const parsed = Number(value);
  return isAdvisorAnalyticsPeriod(parsed) ? parsed : null;
}

export function advisorAnalyticsPeriodLabel(days: AdvisorAnalyticsPeriod): string {
  return `近 ${days} 天`;
}

/** 子站 AI 成本页目前使用 week/month/quarter/all 口径。 */
export function advisorAnalyticsPeriodToCostQuery(
  days: AdvisorAnalyticsPeriod
): "week" | "month" | "quarter" {
  if (days === 7) return "week";
  if (days === 90) return "quarter";
  return "month";
}
