// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams("view=gifts"),
  usePathname: () => "/admin/point-gifts",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  ApiError: class ApiError extends Error {},
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({ can: () => true, role: "owner" }),
}));

vi.mock("@/contexts/AdminSessionContext", () => ({
  useAdminSession: () => ({
    can: () => true,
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

import PointGiftsPage from "../point-gifts/page";

const product = {
  id: "gift-1",
  name: "积分好礼测试",
  priceYuan: 100,
  published: true,
  pointRedeemable: true,
  redeemStock: 10,
  redeemLimitPerUser: null,
  redeemLimitWindowDays: null,
  categoryName: "礼品",
};

describe("积分兑换页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/point-gifts") {
        return Promise.resolve({ products: [product], pagination: { page: 1, total: 1 } });
      }
      if (url === "/api/admin/point-redemptions") {
        return Promise.resolve({
          redemptions: [],
          counts: {},
          pointsTotal: 0,
          pagination: { page: 1, total: 0 },
        });
      }
      return Promise.resolve({});
    });
  });

  it("加载可兑换产品列表", async () => {
    renderAdminPage(<PointGiftsPage />);

    expect((await screen.findAllByText("积分好礼测试")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("礼品").length).toBeGreaterThan(0);
  });
});
