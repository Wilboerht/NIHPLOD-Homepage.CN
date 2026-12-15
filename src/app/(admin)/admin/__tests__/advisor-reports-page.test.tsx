// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const routerReplaceMock = vi.fn();
const searchParamsMock = vi.hoisted(() => ({ current: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: routerReplaceMock, refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => searchParamsMock.current,
  usePathname: () => "/admin/subsites/advisor/reports",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
}));

import AdvisorReportListPage from "../subsites/advisor/reports/page";

const payload = {
  reports: [
    {
      sessionId: "session-1",
      userId: "user-1",
      user: { id: "user-1", nickname: "张三", phoneMasked: "138****8000" },
      createdAt: "2026-12-14T08:00:00.000Z",
      completedAt: "2026-12-14T08:00:00.000Z",
      overallScore: 86,
      skinTypeLabel: "混油性",
      reportVersion: 3,
      dataSource: "ai",
      narrativeSource: "fallback",
      fallbackReason: "timeout",
      expired: false,
    },
  ],
  pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
  days: 30,
};

beforeEach(() => {
  vi.clearAllMocks();
  searchParamsMock.current = new URLSearchParams();
  apiGetMock.mockResolvedValue(payload);
});

describe("测肤报告列表页", () => {
  it("渲染报告摘要并提供详情入口", async () => {
    renderAdminPage(<AdvisorReportListPage />);

    expect((await screen.findAllByText("张三")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("混油性").length).toBeGreaterThan(0);
    expect(screen.getAllByText("86").length).toBeGreaterThan(0);
    expect(screen.getAllByText("规则兜底").length).toBeGreaterThan(0);
    expect(screen.getAllByText("有效").length).toBeGreaterThan(0);

    expect(screen.getAllByRole("link", { name: "查看" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "查看" })[0]).toHaveAttribute(
      "href",
      "/admin/subsites/advisor/reports/session-1?userId=user-1"
    );
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/admin/subsites/advisor/reports",
      expect.objectContaining({ days: "30", source: "all", page: 1, limit: 20 }),
      expect.objectContaining({ signal: expect.any(Object) })
    );
  });

  it("切换文案来源和搜索条件会写入 URL", async () => {
    renderAdminPage(<AdvisorReportListPage />);
    await screen.findAllByText("张三");

    fireEvent.change(screen.getByLabelText("报告文案来源"), {
      target: { value: "fallback" },
    });
    await waitFor(() =>
      expect(routerReplaceMock).toHaveBeenCalledWith(
        "/admin/subsites/advisor/reports?source=fallback",
        { scroll: false }
      )
    );

    fireEvent.change(screen.getByLabelText("搜索测肤报告"), {
      target: { value: "session-1" },
    });
    await waitFor(() =>
      expect(routerReplaceMock).toHaveBeenCalledWith(expect.stringContaining("q=session-1"), {
        scroll: false,
      })
    );
  });
});
