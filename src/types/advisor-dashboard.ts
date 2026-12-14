export interface AdvisorDashboardOverview {
  totalUsers: number;
  totalProducts: number;
  totalSessions: number;
  completedSessions: number;
  todaySessions: number;
  todayCompletions: number;
  completionRate: number;
  /** 有测肤会话的去重用户数；旧子站版本未返回时回退到 totalUsers。 */
  testedUsers?: number;
  /** 子站当前对顾问 AI 开放的产品数；旧版本未返回时显示 —。 */
  aiProducts?: number;
  /** 最近一次产品同步写入时间；旧版本未返回时为空。 */
  productSyncedAt?: string | null;
}

export interface AdvisorSkinTypeDistributionItem {
  key: string;
  name: string;
  value: number;
  fill: string;
}

export interface AdvisorWeeklyGrowthItem {
  day: string;
  started: number;
  completed: number;
}

export interface AdvisorQueueStats {
  queueLength: number;
  runningCount: number;
  maxConcurrent: number;
  estimatedWaitSeconds: number;
  isBusy: boolean;
}

export interface AdvisorAIHealth {
  budget: {
    dailyTokens: number;
    dailyCost: number;
    monthlyTokens: number;
    monthlyCost: number;
  };
  usage: {
    dailyTokens: number;
    dailyCost: number;
    monthlyTokens: number;
    monthlyCost: number;
  };
  dailyUsagePercent: number;
  monthlyUsagePercent: number;
  exhausted: boolean;
  exhaustedReason: string | null;
  circuits: Array<{
    service: string;
    state: string;
    failureCount: number;
    isBlocked: boolean;
  }>;
  thresholds?: {
    budgetWarningPercent: number;
  };
  queues?: {
    general: AdvisorQueueStats;
    vision: AdvisorQueueStats;
    analysis: AdvisorQueueStats;
  };
  cacheMode?: "redis" | "memory";
  status: "healthy" | "warning" | "critical";
}

export interface AdvisorSubsiteDashboard {
  overview: AdvisorDashboardOverview;
  skinTypeDistribution: AdvisorSkinTypeDistributionItem[];
  weeklyGrowth: AdvisorWeeklyGrowthItem[];
  health: AdvisorAIHealth | null;
  generatedAt: string;
}

export type AdvisorDashboardDegradedReason =
  "not_configured" | "unauthorized" | "rate_limited" | "upstream_error";

export interface AdvisorDashboardPayload {
  dashboard: AdvisorSubsiteDashboard | null;
  degraded: boolean;
  reason?: AdvisorDashboardDegradedReason;
}
