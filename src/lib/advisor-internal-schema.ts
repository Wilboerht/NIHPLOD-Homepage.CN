import { z } from "zod";

const costPairSchema = z.object({
  dailyTokens: z.number(),
  dailyCost: z.number(),
  monthlyTokens: z.number(),
  monthlyCost: z.number(),
});

const queueStatsSchema = z.object({
  queueLength: z.number(),
  runningCount: z.number(),
  maxConcurrent: z.number(),
  estimatedWaitSeconds: z.number(),
  isBusy: z.boolean(),
});

export const advisorHealthSchema = z
  .object({
    budget: costPairSchema,
    usage: costPairSchema,
    dailyUsagePercent: z.number(),
    monthlyUsagePercent: z.number(),
    exhausted: z.boolean(),
    exhaustedReason: z.string().nullable(),
    circuits: z.array(
      z.object({
        service: z.string(),
        state: z.string(),
        failureCount: z.number(),
        isBlocked: z.boolean(),
      })
    ),
    thresholds: z
      .object({
        budgetWarningPercent: z.number(),
      })
      .optional()
      .catch(undefined),
    queues: z
      .object({
        general: queueStatsSchema,
        vision: queueStatsSchema,
        analysis: queueStatsSchema,
      })
      .optional()
      .catch(undefined),
    cacheMode: z.enum(["redis", "memory"]).optional().catch(undefined),
    status: z.enum(["healthy", "warning", "critical"]),
  })
  .nullable()
  .catch(null);

export const advisorDashboardSchema = z.object({
  overview: z.object({
    totalUsers: z.number(),
    totalProducts: z.number(),
    totalSessions: z.number(),
    completedSessions: z.number(),
    todaySessions: z.number(),
    todayCompletions: z.number(),
    completionRate: z.number(),
    testedUsers: z.number().optional(),
    aiProducts: z.number().optional(),
    productSyncedAt: z.string().nullable().optional(),
  }),
  skinTypeDistribution: z
    .array(
      z.object({
        key: z.string(),
        name: z.string(),
        value: z.number(),
        fill: z.string(),
      })
    )
    .catch([]),
  weeklyGrowth: z
    .array(
      z.object({
        day: z.string(),
        started: z.number(),
        completed: z.number(),
      })
    )
    .catch([]),
  health: advisorHealthSchema,
  generatedAt: z.string(),
});

const funnelValuesSchema = z.object({
  totalSessions: z.number(),
  reportCompleted: z.number(),
  resultViewed: z.number(),
  reportCompletionRate: z.number(),
});

const funnelSchema = z
  .object({
    days: z.number(),
    ...funnelValuesSchema.shape,
    previous: funnelValuesSchema.optional().catch(undefined),
  })
  .nullable()
  .catch(null);

const reportQualityValuesSchema = z.object({
  totalReports: z.number(),
  aiNarrative: z.number(),
  fallback: z.number(),
  fallbackRate: z.number(),
  avgDurationMs: z.number(),
});

const recentFallbackSchema = z.object({
  sessionId: z.string(),
  userId: z.string().nullable(),
  model: z.string().nullable().optional(),
  fallbackReason: z.string().nullable().optional(),
  diagnosisFindingCount: z.number().optional(),
  issueCount: z.number().optional(),
  durationMs: z.number().nullable().optional(),
  createdAt: z.string(),
});

const reportQualitySchema = z
  .object({
    days: z.number(),
    ...reportQualityValuesSchema.shape,
    previous: reportQualityValuesSchema.optional().catch(undefined),
    recentFallbacks: z.array(recentFallbackSchema).optional().catch(undefined),
  })
  .nullable()
  .catch(null);

const aiCostValuesSchema = z.object({
  totalCost: z.number(),
  totalCalls: z.number(),
  failedCalls: z.number(),
  successRate: z.number(),
  avgDurationMs: z.number(),
});

const aiCostSchema = z
  .object({
    period: z.string(),
    days: z.number().optional(),
    ...aiCostValuesSchema.shape,
    previous: aiCostValuesSchema
      .extend({ period: z.string().optional(), days: z.number().optional() })
      .optional()
      .catch(undefined),
  })
  .nullable()
  .catch(null);

export const advisorAnalyticsSchema = z.object({
  periodDays: z.number().optional(),
  funnel: funnelSchema,
  reportQuality: reportQualitySchema,
  aiCosts: aiCostSchema,
  thresholds: z
    .object({
      fallbackRatePercent: z.number(),
      aiSuccessRatePercent: z.number(),
    })
    .optional()
    .catch(undefined),
  failed: z.array(z.enum(["funnel", "reportQuality", "aiCosts"])).catch([]),
  generatedAt: z.string(),
});
