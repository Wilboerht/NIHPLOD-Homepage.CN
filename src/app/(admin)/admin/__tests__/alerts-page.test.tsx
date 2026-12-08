// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  ApiError: class ApiError extends Error {},
}));

vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: vi.fn(), totpModal: null }),
  isTotpRequired: () => false,
}));

import AdminAlertsPage from "../alerts/page";

const alertItem = {
  id: "audit-1",
  action: "admin_alert_sent",
  targetId: "advisor-health",
  detail: {
    title: "测肤子站健康告警",
    type: "ops",
    ruleKey: "advisor-health",
    lines: ["- 日预算使用率偏高", "- 规则兜底率偏高"],
  },
  createdAt: "2026-12-06T08:00:00.000Z",
};

describe("告警历史页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockResolvedValue([alertItem]);
  });

  it("展示告警标题、类型、规则与明细", async () => {
    render(<AdminAlertsPage />);

    expect(await screen.findByText("测肤子站健康告警")).toBeInTheDocument();
    expect(screen.getByText(/运营群/)).toBeInTheDocument();
    expect(screen.getByText(/advisor-health/)).toBeInTheDocument();
    expect(screen.getByText(/日预算使用率偏高/)).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/audit-logs", {
      action: "admin_alert_sent",
      limit: 50,
    });
  });

  it("展示入队重试与发送失败的投递状态", async () => {
    apiGetMock.mockResolvedValue([
      {
        ...alertItem,
        id: "audit-queued",
        detail: { ...alertItem.detail, delivery: "queued" },
      },
      {
        ...alertItem,
        id: "audit-failed",
        detail: { ...alertItem.detail, delivery: "failed" },
      },
    ]);
    render(<AdminAlertsPage />);

    expect(await screen.findByText("已入队重试")).toBeInTheDocument();
    expect(screen.getByText("发送失败")).toBeInTheDocument();
  });

  it("无记录时展示空态", async () => {
    apiGetMock.mockResolvedValue([]);
    render(<AdminAlertsPage />);

    expect(await screen.findByText("暂无告警历史")).toBeInTheDocument();
  });
});
