// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const apiDeleteMock = vi.fn();
const navigationState = vi.hoisted(() => ({ searchParams: new URLSearchParams() }));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: vi.fn(),
  apiDelete: (...args: unknown[]) => apiDeleteMock(...args),
  ApiError: class ApiError extends Error {},
}));

vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: vi.fn(), totpModal: null }),
  isTotpRequired: () => false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/admin/alerts",
  useSearchParams: () => navigationState.searchParams,
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    id: "admin-1",
    role: "owner",
    permissions: new Set<string>(),
    can: () => true,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

import AdminAlertsPage from "../alerts/page";

const alertItem = {
  id: "alert-1",
  action: "admin_alert_sent",
  outcome: "success",
  createdAt: "2026-12-06T08:00:00.000Z",
  title: "测肤子站健康告警",
  type: "ops",
  ruleKey: "advisor-health",
  eventKey: "system.alert",
  delivery: "sent" as const,
  lines: ["- 日预算使用率偏高", "- 规则兜底率偏高"],
  linesRestricted: false,
  detailTruncated: false,
};

const pagination = { page: 1, pageSize: 20, total: 1, totalPages: 1 };

describe("告警历史页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navigationState.searchParams = new URLSearchParams("view=notifications");
    apiGetMock.mockResolvedValue({
      items: [alertItem],
      pagination,
      generatedAt: "2026-12-06T08:01:00.000Z",
    });
  });

  it("展示告警标题、类型、规则与明细，并调用新告警接口", async () => {
    renderAdminPage(<AdminAlertsPage />);

    expect(await screen.findByText("测肤子站健康告警")).toBeInTheDocument();
    // 类型标签同时出现在筛选下拉中，使用 findAll 断言页面内存在即可
    expect(screen.getAllByText(/运营群/).length).toBeGreaterThan(0);
    expect(screen.getByText(/advisor-health/)).toBeInTheDocument();
    expect(screen.getByText(/日预算使用率偏高/)).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/alerts", {
      page: 1,
      pageSize: 20,
      type: undefined,
      delivery: undefined,
      startDate: undefined,
      endDate: undefined,
    });
  });

  it("按 URL 传递分页、类型、投递状态与日期范围", async () => {
    navigationState.searchParams = new URLSearchParams(
      "view=notifications&page=2&type=ops&delivery=sent&startDate=2026-12-01&endDate=2026-12-07"
    );
    renderAdminPage(<AdminAlertsPage />);

    await screen.findByText("测肤子站健康告警");
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/alerts", {
      page: 2,
      pageSize: 20,
      type: "ops",
      delivery: "sent",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
    });
  });

  it("展示入队重试与发送失败的投递状态", async () => {
    apiGetMock.mockResolvedValue({
      items: [
        { ...alertItem, id: "alert-queued", title: "入队告警", delivery: "queued" },
        { ...alertItem, id: "alert-failed", title: "失败告警", delivery: "failed" },
      ],
      pagination: { ...pagination, total: 2 },
    });
    renderAdminPage(<AdminAlertsPage />);

    expect((await screen.findAllByText("已入队重试")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("发送失败").length).toBeGreaterThan(0);
  });

  it("无记录时展示空态", async () => {
    apiGetMock.mockResolvedValue({
      items: [],
      pagination: { ...pagination, total: 0 },
    });
    renderAdminPage(<AdminAlertsPage />);

    expect(await screen.findByText("暂无通知发送记录")).toBeInTheDocument();
  });

  it("展示明细截断提示与相关审计明细入口", async () => {
    apiGetMock.mockResolvedValue({
      items: [{ ...alertItem, detailTruncated: true, lines: [] }],
      pagination,
      generatedAt: "2026-12-06T08:01:00.000Z",
    });
    renderAdminPage(<AdminAlertsPage />);

    expect(await screen.findByText(/已超过存储上限/)).toBeInTheDocument();
    const auditLink = screen.getByRole("link", { name: "查看相关审计明细" });
    expect(auditLink.getAttribute("href")).toContain("action=admin_alert_sent");
    expect(auditLink.getAttribute("href")).toContain("actorType=ALL");
    expect(auditLink.getAttribute("href")).toContain("targetId=advisor-health");
  });

  it("缺少审计敏感权限时展示明细隐藏提示", async () => {
    apiGetMock.mockResolvedValue({
      items: [{ ...alertItem, lines: [], linesRestricted: true }],
      pagination,
      generatedAt: "2026-12-06T08:01:00.000Z",
    });
    renderAdminPage(<AdminAlertsPage />);

    expect(await screen.findByText(/仅对具备审计敏感权限/)).toBeInTheDocument();
  });

  it("默认打开告警事件视图并展示活跃告警与时间线", async () => {
    navigationState.searchParams = new URLSearchParams();
    apiGetMock.mockResolvedValue({
      items: [
        {
          id: "event-activated",
          alertKey: "cron",
          label: "定时任务失败次数",
          href: "/admin/cron-tasks",
          severity: "warning",
          transition: "ACTIVATED",
          count: 3,
          previousCount: 0,
          occurredAt: "2026-12-10T08:00:00.000Z",
        },
        {
          id: "event-resolved",
          alertKey: "cron",
          label: "定时任务失败次数",
          href: "/admin/cron-tasks",
          severity: "warning",
          transition: "RESOLVED",
          count: 0,
          previousCount: 3,
          occurredAt: "2026-12-10T09:00:00.000Z",
        },
      ],
      pagination: { ...pagination, total: 2 },
      activeStates: [
        {
          key: "cron",
          label: "定时任务失败次数",
          href: "/admin/cron-tasks",
          severity: "warning",
          count: 3,
          firstSeenAt: "2026-12-10T08:00:00.000Z",
          lastSeenAt: "2026-12-10T08:10:00.000Z",
        },
      ],
      generatedAt: "2026-12-10T09:01:00.000Z",
    });
    renderAdminPage(<AdminAlertsPage />);

    expect(await screen.findByText("当前活跃告警")).toBeInTheDocument();
    expect(screen.getByText("状态变更记录")).toBeInTheDocument();
    expect(screen.getAllByText("触发").length).toBeGreaterThan(0);
    expect(screen.getAllByText("恢复").length).toBeGreaterThan(0);
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/alerts/events", {
      page: 1,
      pageSize: 20,
      alertKey: undefined,
      transition: undefined,
      startDate: undefined,
      endDate: undefined,
    });
  });

  it("告警事件按 URL 传递分页与筛选项", async () => {
    navigationState.searchParams = new URLSearchParams(
      "view=events&page=2&alertKey=cron&transition=ACTIVATED&startDate=2026-12-01&endDate=2026-12-07"
    );
    apiGetMock.mockResolvedValue({
      items: [],
      pagination: { ...pagination, total: 0 },
      activeStates: [],
      generatedAt: "2026-12-10T09:01:00.000Z",
    });
    renderAdminPage(<AdminAlertsPage />);

    await screen.findByText("暂无告警事件");
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/alerts/events", {
      page: 2,
      pageSize: 20,
      alertKey: "cron",
      transition: "ACTIVATED",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
    });
  });
});
