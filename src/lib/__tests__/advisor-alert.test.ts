import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  advisorRequest: vi.fn(),
  notifyWithCooldown: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/advisor-internal", () => ({
  advisorRequest: mocks.advisorRequest,
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: mocks.notifyWithCooldown,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: {
    warn: mocks.warn,
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    log: vi.fn(),
  },
}));

import { scanAdvisorAlerts } from "@/lib/advisor-alert";

const overview = {
  overview: {
    totalUsers: 10,
    totalProducts: 5,
    totalSessions: 20,
    completedSessions: 15,
    todaySessions: 2,
    todayCompletions: 1,
    completionRate: 75,
  },
  skinTypeDistribution: [],
  weeklyGrowth: [],
  health: {
    budget: { dailyTokens: 100, dailyCost: 10, monthlyTokens: 1000, monthlyCost: 100 },
    usage: { dailyTokens: 20, dailyCost: 2, monthlyTokens: 200, monthlyCost: 20 },
    dailyUsagePercent: 20,
    monthlyUsagePercent: 20,
    exhausted: false,
    exhaustedReason: null,
    circuits: [],
    thresholds: { budgetWarningPercent: 80 },
    queues: {
      general: {
        queueLength: 0,
        runningCount: 0,
        maxConcurrent: 20,
        estimatedWaitSeconds: 0,
        isBusy: false,
      },
      vision: {
        queueLength: 0,
        runningCount: 0,
        maxConcurrent: 20,
        estimatedWaitSeconds: 0,
        isBusy: false,
      },
      analysis: {
        queueLength: 0,
        runningCount: 0,
        maxConcurrent: 20,
        estimatedWaitSeconds: 0,
        isBusy: false,
      },
    },
    cacheMode: "redis",
    status: "healthy",
  },
  generatedAt: "2026-12-06T08:00:00.000Z",
};

const analytics = {
  periodDays: 30,
  funnel: {
    days: 30,
    totalSessions: 10,
    reportCompleted: 8,
    resultViewed: 6,
    reportCompletionRate: 80,
  },
  reportQuality: {
    days: 30,
    totalReports: 10,
    aiNarrative: 9,
    fallback: 1,
    fallbackRate: 5,
    avgDurationMs: 1000,
  },
  aiCosts: {
    period: "30d",
    days: 30,
    totalCost: 1,
    totalCalls: 10,
    failedCalls: 0,
    successRate: 99,
    avgDurationMs: 800,
  },
  thresholds: { fallbackRatePercent: 10, aiSuccessRatePercent: 95 },
  failed: [],
  generatedAt: "2026-12-06T08:00:00.000Z",
};

function mockHealthyRequests() {
  mocks.advisorRequest.mockImplementation((path: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      data: {
        success: true,
        data: path.includes("dashboard") ? overview : analytics,
      },
    })
  );
}

describe("advisor-alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ADVISOR_ALERT_ENABLED;
    delete process.env.ADVISOR_ALERT_COOLDOWN_MINUTES;
    mockHealthyRequests();
  });

  afterEach(() => {
    delete process.env.ADVISOR_ALERT_ENABLED;
    delete process.env.ADVISOR_ALERT_COOLDOWN_MINUTES;
  });

  it("全部健康时不发送告警", async () => {
    const result = await scanAdvisorAlerts();
    expect(result.issues).toEqual([]);
    expect(result.alerted).toBe(false);
    expect(mocks.notifyWithCooldown).not.toHaveBeenCalled();
  });

  it("预算、熔断、兜底率、成功率异常时聚合发送 ops 告警", async () => {
    const warningOverview = {
      ...overview,
      health: {
        ...overview.health,
        dailyUsagePercent: 85,
        status: "warning" as const,
        circuits: [{ service: "text-deepseek", state: "open", failureCount: 3, isBlocked: true }],
      },
    };
    const warningAnalytics = {
      ...analytics,
      reportQuality: { ...analytics.reportQuality, fallbackRate: 12 },
      aiCosts: { ...analytics.aiCosts, successRate: 90 },
    };
    mocks.advisorRequest.mockImplementation((path: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        data: {
          success: true,
          data: path.includes("dashboard") ? warningOverview : warningAnalytics,
        },
      })
    );

    const result = await scanAdvisorAlerts();
    expect(result.alerted).toBe(true);
    expect(mocks.notifyWithCooldown).toHaveBeenCalledTimes(1);
    const alert = mocks.notifyWithCooldown.mock.calls[0][0];
    expect(alert.type).toBe("admin");
    expect(alert.title).toBe("测肤子站健康告警");
    expect(alert.lines.join("\n")).toContain("日预算使用率偏高");
    expect(alert.lines.join("\n")).toContain("text-deepseek 已熔断");
    expect(alert.lines.join("\n")).toContain("规则兜底率偏高");
    expect(alert.lines.join("\n")).toContain("AI 调用成功率偏低");
  });

  it("子站接口不可用时发送告警", async () => {
    mocks.advisorRequest.mockImplementation((path: string) =>
      path.includes("dashboard")
        ? Promise.resolve({ ok: true, status: 200, data: { success: true, data: overview } })
        : Promise.resolve({
            ok: false,
            status: 500,
            code: "UPSTREAM_ERROR",
            message: "down",
          })
    );

    const result = await scanAdvisorAlerts();
    expect(result.alerted).toBe(true);
    expect(mocks.notifyWithCooldown.mock.calls[0][0].lines.join("\n")).toContain("分析接口不可用");
  });

  it("AI 健康数据不可用时发送告警", async () => {
    mocks.advisorRequest.mockImplementation((path: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        data: {
          success: true,
          data: path.includes("dashboard") ? { ...overview, health: null } : analytics,
        },
      })
    );

    const result = await scanAdvisorAlerts();
    expect(result.alerted).toBe(true);
    expect(mocks.notifyWithCooldown.mock.calls[0][0].lines.join("\n")).toContain(
      "AI 健康数据不可用"
    );
  });

  it("两端均未配置时跳过告警", async () => {
    mocks.advisorRequest.mockResolvedValue({
      ok: false,
      status: 0,
      code: "NOT_CONFIGURED",
      message: "not configured",
    });

    const result = await scanAdvisorAlerts();
    expect(result.alerted).toBe(false);
    expect(mocks.notifyWithCooldown).not.toHaveBeenCalled();
  });

  it("ADVISOR_ALERT_ENABLED=false 时完全不请求子站", async () => {
    process.env.ADVISOR_ALERT_ENABLED = "false";
    const result = await scanAdvisorAlerts();
    expect(result.enabled).toBe(false);
    expect(mocks.advisorRequest).not.toHaveBeenCalled();
  });
});
