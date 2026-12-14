// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const canMock = vi.fn();
const downloadTextFileMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/subsites/advisor",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  ApiError: class ApiError extends Error {
    status?: number;
  },
}));

vi.mock("@/lib/client-download", () => ({
  downloadFromUrl: vi.fn(),
  downloadTextFile: (...args: unknown[]) => downloadTextFileMock(...args),
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({ can: canMock, loading: false, role: "owner" }),
}));

import AdvisorSubsitePage from "../subsites/advisor/page";

const overview = {
  dashboard: {
    overview: {
      totalUsers: 100,
      totalProducts: 12,
      totalSessions: 500,
      completedSessions: 400,
      todaySessions: 20,
      todayCompletions: 16,
      completionRate: 80,
    },
    skinTypeDistribution: [
      { key: "dry", name: "干性", value: 60, fill: "#000" },
      { key: "oily", name: "油性", value: 40, fill: "#111" },
    ],
    weeklyGrowth: [{ day: "Mon", started: 10, completed: 8 }],
    health: {
      budget: { dailyTokens: 1000, dailyCost: 10, monthlyTokens: 20000, monthlyCost: 100 },
      usage: { dailyTokens: 200, dailyCost: 2, monthlyTokens: 6000, monthlyCost: 30 },
      dailyUsagePercent: 20,
      monthlyUsagePercent: 30,
      exhausted: false,
      exhaustedReason: null,
      circuits: [],
      thresholds: { budgetWarningPercent: 80 },
      status: "healthy",
    },
    generatedAt: "2026-12-06T08:00:00.000Z",
  },
  degraded: false,
};

const analytics = {
  analytics: {
    periodDays: 30,
    funnel: {
      days: 30,
      totalSessions: 500,
      reportCompleted: 400,
      resultViewed: 300,
      reportCompletionRate: 80,
      previous: {
        totalSessions: 400,
        reportCompleted: 360,
        resultViewed: 280,
        reportCompletionRate: 78,
      },
    },
    reportQuality: {
      days: 30,
      totalReports: 400,
      aiNarrative: 350,
      fallback: 50,
      fallbackRate: 12.5,
      avgDurationMs: 1200,
      previous: {
        totalReports: 380,
        aiNarrative: 342,
        fallback: 38,
        fallbackRate: 10,
        avgDurationMs: 1400,
      },
      recentFallbacks: [
        {
          sessionId: "session-1",
          userId: "user-1",
          model: "qwen-plus",
          fallbackReason: "timeout",
          diagnosisFindingCount: 2,
          issueCount: 1,
          durationMs: 900,
          createdAt: "2026-12-06T08:00:00.000Z",
        },
      ],
    },
    aiCosts: {
      period: "30d",
      days: 30,
      totalCost: 12.5,
      totalCalls: 100,
      failedCalls: 2,
      successRate: 90,
      avgDurationMs: 1000,
      previous: {
        totalCost: 10,
        totalCalls: 80,
        failedCalls: 1,
        successRate: 98,
        avgDurationMs: 900,
      },
    },
    thresholds: { fallbackRatePercent: 10, aiSuccessRatePercent: 95 },
    failed: [],
    generatedAt: "2026-12-06T08:00:00.000Z",
  },
  degraded: false,
};

function mockRequests() {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(overview);
    if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
    return Promise.resolve({});
  });
}

describe("测肤子站概览页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    canMock.mockReturnValue(true);
    mockRequests();
  });

  it("并行加载概览与分析摘要，并提供工作台主入口", async () => {
    renderAdminPage(<AdvisorSubsitePage />);

    expect((await screen.findAllByText("测肤用户")).length).toBeGreaterThan(0);
    expect(await screen.findByText(/肤质以 干性 为主/)).toBeInTheDocument();
    expect(await screen.findByText("数据分析摘要")).toBeInTheDocument();
    expect(await screen.findByText("转化漏斗")).toBeInTheDocument();
    expect(screen.getByText(/近 30 天 · 500 次会话 · 完成率 80.0%/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /打开测肤工作台/ })[0]).toHaveAttribute(
      "href",
      expect.stringContaining("/api/admin/auth/sso/start")
    );
    expect(screen.getByRole("link", { name: "质量分析" })).toHaveAttribute(
      "href",
      expect.stringContaining("report-quality")
    );
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/subsites/advisor/overview");
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/subsites/advisor/analytics", {
      days: 30,
    });
  });

  it("展示测肤用户、AI 可用产品与产品同步时间，并支持下钻", async () => {
    const data = JSON.parse(JSON.stringify(overview));
    data.dashboard.overview.testedUsers = 80;
    data.dashboard.overview.aiProducts = 8;
    data.dashboard.overview.productSyncedAt = "2026-12-14T08:00:00.000Z";
    data.dashboard.generatedAt = "2026-12-17T08:00:00.000Z";
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(data);
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect((await screen.findAllByText("测肤用户")).length).toBeGreaterThan(0);
    expect(screen.getByText("80")).toBeInTheDocument();
    expect(screen.getByText(/AI 可用 8/)).toBeInTheDocument();
    expect(screen.getByText("同步延迟 3 天")).toBeInTheDocument();

    expect(screen.getByRole("link", { name: "测肤用户：查看详情" })).toHaveAttribute(
      "href",
      expect.stringContaining("/admin/auth/sso/start")
    );
    expect(screen.getByRole("link", { name: "产品库：查看详情" })).toHaveAttribute(
      "href",
      expect.stringContaining("/admin/auth/sso/start")
    );
  });

  it("概览降级时，分析摘要仍独立展示", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") {
        return Promise.resolve({ dashboard: null, degraded: true, reason: "upstream_error" });
      }
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("测肤子站暂不可用")).toBeInTheDocument();
    expect(await screen.findByText("数据分析摘要")).toBeInTheDocument();
    expect(await screen.findByText("转化漏斗")).toBeInTheDocument();
  });

  it("无概览权限时不请求分析接口，但保留工作台入口", async () => {
    canMock.mockImplementation((permission: string) => permission === "advisor:access");
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("无权查看测肤子站概览")).toBeInTheDocument();
    expect(
      apiGetMock.mock.calls.some(([url]) =>
        String(url).includes("/api/admin/subsites/advisor/analytics")
      )
    ).toBe(false);
    expect(screen.getAllByRole("link", { name: /打开测肤工作台/ }).length).toBeGreaterThan(0);
  });

  it("AI 健康正常时折叠为一行摘要", async () => {
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText(/今日预算 20% · 本月 30% · 熔断器全部正常/)).toBeInTheDocument();
  });

  it("预算未配置时摘要不显示 0%", async () => {
    const data = JSON.parse(JSON.stringify(overview));
    data.dashboard.health.budget = {
      dailyTokens: 0,
      dailyCost: 0,
      monthlyTokens: 0,
      monthlyCost: 0,
    };
    data.dashboard.health.usage = {
      dailyTokens: 0,
      dailyCost: 0,
      monthlyTokens: 0,
      monthlyCost: 0,
    };
    data.dashboard.health.dailyUsagePercent = 0;
    data.dashboard.health.monthlyUsagePercent = 0;
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(data);
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText(/预算未配置 · 熔断器全部正常/)).toBeInTheDocument();
  });

  it("健康阈值由后端下发，85% 在 90% 阈值下仍折叠", async () => {
    const data = JSON.parse(JSON.stringify(overview));
    data.dashboard.health.dailyUsagePercent = 85;
    data.dashboard.health.thresholds = { budgetWarningPercent: 90 };
    data.dashboard.health.status = "healthy";
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(data);
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText(/今日预算 85% · 本月 30% · 熔断器全部正常/)).toBeInTheDocument();
  });

  it("打开分布详情后展示完整肤质图例与 7 日累计", async () => {
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("分布与趋势")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看 分布与趋势 详情" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getAllByText("干性").length).toBeGreaterThan(0);
    expect(screen.getAllByText("油性").length).toBeGreaterThan(0);
    expect(screen.getByText("肤质样本")).toBeInTheDocument();
    expect(screen.getByText("7 日开始")).toBeInTheDocument();
    expect(screen.getByText("7 日完成")).toBeInTheDocument();
    expect(screen.getAllByText("完成率").length).toBeGreaterThan(0);
  });

  it("AI 健康异常时可在弹窗查看预算与熔断明细", async () => {
    const data = JSON.parse(JSON.stringify(overview));
    data.dashboard.health.status = "warning";
    data.dashboard.health.dailyUsagePercent = 92;
    data.dashboard.health.circuits = [
      { service: "deepseek", state: "open", failureCount: 3, isBlocked: true },
    ];
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(data);
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect((await screen.findAllByText("注意")).length).toBeGreaterThan(0);
    expect(screen.getByText(/1 个熔断器异常/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看 AI 健康详情" }));

    expect(await screen.findByText("AI 健康详情")).toBeInTheDocument();
    expect(await screen.findByText(/deepseek 已熔断/)).toBeInTheDocument();
    expect(screen.getByText("今日预算")).toBeInTheDocument();
  });

  it("刷新分析摘要失败时保留上次数据并提示", async () => {
    let failAnalytics = false;
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(overview);
      if (url === "/api/admin/subsites/advisor/analytics") {
        return failAnalytics
          ? Promise.reject(new Error("分析接口超时"))
          : Promise.resolve(analytics);
      }
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);
    expect(await screen.findByText(/500 次会话/)).toBeInTheDocument();

    failAnalytics = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新全部" }));

    expect(await screen.findByText("分析摘要刷新失败，展示上次数据")).toBeInTheDocument();
    expect(screen.getByText(/500 次会话/)).toBeInTheDocument();
    expect(screen.getByText("分析接口超时")).toBeInTheDocument();
  });

  it("概览刷新失败时保留上次数据并提示", async () => {
    let failOverview = false;
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") {
        return failOverview ? Promise.reject(new Error("概览接口超时")) : Promise.resolve(overview);
      }
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(analytics);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);
    expect(await screen.findByText("运行概览")).toBeInTheDocument();

    failOverview = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新全部" }));

    expect(await screen.findByText("概览刷新失败，展示上次数据")).toBeInTheDocument();
    expect(screen.getByText("运行概览")).toBeInTheDocument();
    expect(screen.getByText(/加载测肤子站概览失败，请稍后重试/)).toBeInTheDocument();
  });

  it("展示环比与后端阈值告警", async () => {
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("兜底偏高")).toBeInTheDocument();
    expect(screen.getByText("成功率偏低")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看 AI 成本 详情" }));

    expect(screen.getAllByText(/较上期/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\+25.0%/).length).toBeGreaterThan(0);
  });

  it("隐藏 ±1% 以下的环比变化", async () => {
    const close = JSON.parse(JSON.stringify(analytics));
    close.analytics.funnel.previous = {
      totalSessions: 499.8,
      reportCompleted: 399.8,
      resultViewed: 299.8,
      reportCompletionRate: 79.9,
    };
    close.analytics.reportQuality.previous = {
      totalReports: 399.8,
      aiNarrative: 349.8,
      fallback: 49.8,
      fallbackRate: 12.49,
      avgDurationMs: 1199,
    };
    close.analytics.aiCosts.previous = {
      totalCost: 12.48,
      totalCalls: 99.8,
      failedCalls: 1.99,
      successRate: 89.9,
      avgDurationMs: 999,
    };
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/advisor/overview") return Promise.resolve(overview);
      if (url === "/api/admin/subsites/advisor/analytics") return Promise.resolve(close);
      return Promise.resolve({});
    });

    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("AI 成本")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看 转化漏斗 详情" }));

    expect(screen.getAllByText(/较上期无显著变化/)).toHaveLength(4);
    expect(screen.queryAllByText(/较上期 [+-]/)).toHaveLength(0);
  });

  it("有报告权限时展示最近兜底计数并链接详情", async () => {
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("最近兜底 1 条")).toBeInTheDocument();
    fireEvent.click(screen.getByText("最近兜底 1 条"));
    expect(screen.getByRole("link", { name: "查看报告" })).toHaveAttribute(
      "href",
      "/admin/subsites/advisor/reports/session-1?userId=user-1"
    );
  });

  it("缺少报告权限时不展示最近兜底", async () => {
    canMock.mockImplementation(
      (permission: string) => permission !== "users:read" && permission !== "advisor:report:read"
    );
    renderAdminPage(<AdvisorSubsitePage />);

    expect(await screen.findByText("兜底偏高")).toBeInTheDocument();
    expect(screen.queryByText(/最近兜底/)).not.toBeInTheDocument();
  });

  it("切换周期后按 days=7 请求分析接口", async () => {
    renderAdminPage(<AdvisorSubsitePage />);
    expect(await screen.findByText("运行概览")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("选择统计周期"), { target: { value: "7" } });

    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith("/api/admin/subsites/advisor/analytics", {
        days: 7,
      });
    });
  });

  it("支持暂停和恢复自动刷新", async () => {
    renderAdminPage(<AdvisorSubsitePage />);
    expect(await screen.findByText("运行概览")).toBeInTheDocument();

    const autoRefresh = screen.getByRole("switch", { name: "自动刷新" });
    fireEvent.click(autoRefresh);
    expect(await screen.findByText("已暂停")).toBeInTheDocument();

    fireEvent.click(autoRefresh);
    expect(screen.queryByText("已暂停")).not.toBeInTheDocument();
  });

  it("可导出分析摘要 CSV", async () => {
    renderAdminPage(<AdvisorSubsitePage />);
    expect(await screen.findByText("转化漏斗")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "导出分析摘要 CSV" }));

    expect(downloadTextFileMock).toHaveBeenCalledTimes(1);
    const [filename, content] = downloadTextFileMock.mock.calls[0] as [string, string];
    expect(filename).toMatch(/^advisor-analytics-30d-\d{8}\.csv$/);
    expect(content).toContain("测肤子站分析摘要");
    expect(content).toContain("转化漏斗");
    expect(content).toContain("兜底偏高");
  });
});
