// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  ApiError: class ApiError extends Error {
    code?: string;
  },
}));
vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: vi.fn().mockResolvedValue(true), totpModal: null }),
  isTotpRequired: () => false,
}));

import { UserAdvisorProfilePanel } from "../UserAdvisorProfilePanel";

function payload(overrides: Record<string, unknown> = {}) {
  return {
    profile: {
      肤质: "干皮",
      过敏史: "香精",
      当前阶段: "进阶期（阶段2/3）",
      阶段开始: "2026-12-01",
      随访时间: "2026-12-29",
    },
    lastReportId: "report-12345678",
    lastPlan: "早晚温和清洁，注意保湿。",
    stageStartedAt: "2026-12-01T00:00:00.000Z",
    followUpAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    version: 3,
    consent: {
      granted: true,
      version: "2026-12-09",
      grantedAt: "2026-12-09T10:00:00.000Z",
    },
    ...overrides,
  };
}

describe("UserAdvisorProfilePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockResolvedValue(payload());
  });

  it("renders grouped profile data and sensitive disclosure", async () => {
    render(<UserAdvisorProfilePanel userId="user-1" canReadReport />);

    expect(await screen.findByText("护肤顾问画像")).toBeInTheDocument();
    expect(screen.getByText("敏感健康信息")).toBeInTheDocument();
    expect(screen.getByText("基础护肤档案")).toBeInTheDocument();
    expect(screen.getByText("护理阶段与方案")).toBeInTheDocument();
    expect(screen.getByText("香精")).toBeInTheDocument();
    expect(screen.getByText("早晚温和清洁，注意保湿。")).toBeInTheDocument();
    expect(screen.getByText("已同意")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /查看报告/ })).toHaveAttribute(
      "href",
      "/admin/subsites/advisor/reports/report-12345678?userId=user-1"
    );
  });

  it("renders the empty state when no profile exists", async () => {
    apiGetMock.mockResolvedValue(payload({ profile: {}, lastReportId: null, lastPlan: null }));

    render(<UserAdvisorProfilePanel userId="user-1" canReadReport />);

    expect(await screen.findByText("暂无顾问画像")).toBeInTheDocument();
    expect(screen.queryByText("敏感健康信息")).not.toBeInTheDocument();
  });

  it("does not show a report link without report permission", async () => {
    render(<UserAdvisorProfilePanel userId="user-1" canReadReport={false} />);

    expect(await screen.findByText("已生成（无报告权限）")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /查看报告/ })).not.toBeInTheDocument();
  });
});
