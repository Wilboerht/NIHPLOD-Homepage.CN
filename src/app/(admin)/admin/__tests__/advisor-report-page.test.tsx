// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const apiGetMock = vi.fn();
const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useParams: () => ({ sessionId: "session-1" }),
  useSearchParams: () => new URLSearchParams("userId=user-1"),
  useRouter: () => ({ push: pushMock, back: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  ApiError: class ApiError extends Error {
    status?: number;
  },
}));

vi.mock("@/hooks/useTotpConfirm", () => {
  const requireTotp = vi.fn();
  return {
    useTotpConfirm: () => ({ requireTotp, totpModal: null }),
    isTotpRequired: () => false,
  };
});

vi.mock("@/components/admin/users/AdvisorReports", () => ({
  AdvisorReportDetailView: ({ detail }: { detail: { sessionId: string } }) => (
    <div>报告详情 {detail.sessionId}</div>
  ),
}));

import AdvisorSessionReportPage from "../subsites/advisor/reports/[sessionId]/page";

const detail = {
  sessionId: "session-1",
  createdAt: "2026-12-06T08:00:00.000Z",
  completedAt: "2026-12-06T08:05:00.000Z",
  expiresAt: null,
  expired: false,
  personaLabel: "干性",
  summary: {},
  result: {},
  faceAnalysis: null,
};

describe("测肤报告详情页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockResolvedValue(detail);
  });

  it("按 userId + sessionId 获取报告并展示只读详情", async () => {
    render(<AdvisorSessionReportPage />);

    expect(await screen.findByText("报告详情 session-1")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/users/user-1/advisor/reports/session-1");
  });

  it("API 失败时展示错误和重试", async () => {
    apiGetMock.mockRejectedValue(new Error("没有完整报告权限"));
    render(<AdvisorSessionReportPage />);

    expect(await screen.findByText("无法打开测肤报告")).toBeInTheDocument();
    expect(screen.getByText("没有完整报告权限")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});
