// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CustomerServiceKpiModal } from "../CustomerServiceKpiModal";

const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
}));

const response = {
  range: { days: 7, start: "2026-12-08", end: "2026-12-14" },
  totals: {
    conversations: 12,
    closed: 5,
    handoffPending: 2,
    activeUnread: 3,
    adminReplies: 28,
    csatCount: 4,
    csatAvg: 4.5,
  },
  csatDistribution: [
    { rating: 5, count: 3 },
    { rating: 4, count: 1 },
  ],
  perAgent: [
    {
      adminId: "admin-1",
      adminName: "Hank",
      replies: 28,
      closed: 5,
      csatCount: 4,
      csatAvg: 4.5,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  apiGetMock.mockResolvedValue(response);
});

describe("CustomerServiceKpiModal", () => {
  it("打开后加载并展示客服数据", async () => {
    render(<CustomerServiceKpiModal open onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "客服数据" })).toBeInTheDocument();
    expect(await screen.findByText("新增会话")).toBeInTheDocument();
    expect(screen.getByText("人工回复")).toBeInTheDocument();
    expect(screen.getByText("Hank")).toBeInTheDocument();
    expect(screen.getByText("4.50 / 5")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/customer-service/kpi", { days: 7 });
  });

  it("切换周期后重新请求，关闭时不请求", async () => {
    const { rerender } = render(<CustomerServiceKpiModal open onClose={vi.fn()} />);
    await screen.findByText("新增会话");

    fireEvent.change(screen.getByLabelText("统计周期"), { target: { value: "30" } });
    await waitFor(() =>
      expect(apiGetMock).toHaveBeenCalledWith("/api/admin/customer-service/kpi", { days: 30 })
    );

    const callsBeforeClose = apiGetMock.mock.calls.length;
    rerender(<CustomerServiceKpiModal open={false} onClose={vi.fn()} />);
    expect(apiGetMock).toHaveBeenCalledTimes(callsBeforeClose);
  });
});
