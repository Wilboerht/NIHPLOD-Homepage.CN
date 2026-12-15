// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { searchParamsRef } = vi.hoisted(() => ({
  searchParamsRef: { current: new URLSearchParams() },
}));

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  ApiError: class ApiError extends Error {
    code?: string;
  },
}));

const canMock = vi.fn();
vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({ can: canMock, role: "support" }),
}));
vi.mock("@/contexts/AdminSessionContext", () => ({
  useAdminSession: () => ({
    can: canMock,
    loading: false,
    redirecting: false,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: vi.fn().mockResolvedValue(true), totpModal: null }),
  isTotpRequired: () => false,
}));
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/redemption-after-sales",
  useSearchParams: () => searchParamsRef.current,
}));

import RedemptionAfterSalesPage from "../redemption-after-sales/page";

const baseItem = {
  id: "rd-1",
  productName: "测试礼品",
  points: 500,
  status: "AFTER_SALES_REQUESTED",
  createdAt: "2026-11-01T10:00:00.000Z",
  afterSalesRequestedAt: "2026-11-01T10:00:00.000Z",
  afterSalesReason: "商品破损",
  afterSalesReviewNote: null,
  afterSalesApprovedAt: null,
  returnWaybillNo: null,
  returnCarrier: null,
  returnReceivedAt: null,
  refundedPoints: 0,
  refundedAt: null,
  user: { id: "user-1", phone: "138****8000", nickname: "测试用户", status: "ACTIVE" },
};

function mockList(item = baseItem) {
  apiGetMock.mockResolvedValue({
    redemptions: [item],
    counts: { [item.status]: 1 },
    pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  });
}

describe("兑换售后页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsRef.current = new URLSearchParams();
    canMock.mockImplementation((permission: string) =>
      ["redemptions:after-sales", "approvals:request"].includes(permission)
    );
    apiPostMock.mockResolvedValue({});
    mockList();
  });

  it("ACTIVE 深链展示处理中 tab 并聚合三个状态计数", async () => {
    searchParamsRef.current = new URLSearchParams("status=ACTIVE");
    apiGetMock.mockResolvedValue({
      redemptions: [baseItem],
      counts: { AFTER_SALES_REQUESTED: 1, RETURNING: 1, RETURNED: 1 },
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
    });

    render(<RedemptionAfterSalesPage />);

    const activeTab = await screen.findByRole("button", { name: /处理中/ });
    expect(activeTab).toHaveAttribute("aria-pressed", "true");
    expect(activeTab).toHaveTextContent("3");
    await waitFor(() => {
      expect(apiGetMock).toHaveBeenCalledWith(
        "/api/admin/point-redemptions",
        expect.objectContaining({ status: "ACTIVE" }),
        expect.objectContaining({ signal: expect.any(Object) })
      );
    });
  });

  it("审核通过使用正式弹窗提交，而不是原生 prompt", async () => {
    render(<RedemptionAfterSalesPage />);

    fireEvent.pointerDown((await screen.findAllByRole("button", { name: "更多操作" }))[0], {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "通过售后" }));
    expect(await screen.findByText("通过售后申请")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认通过" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/api/admin/point-redemptions/rd-1/after-sales/review",
        expect.objectContaining({ approve: true })
      );
    });
  });

  it("非退分权限客服可对高积分订单发起 owner 审批", async () => {
    mockList({ ...baseItem, status: "RETURNED", points: 12000 });

    render(<RedemptionAfterSalesPage />);

    expect((await screen.findAllByRole("button", { name: "申请退分审批" })).length).toBeGreaterThan(
      0
    );
    expect(screen.queryByRole("button", { name: "关闭" })).not.toBeInTheDocument();
  });
});
