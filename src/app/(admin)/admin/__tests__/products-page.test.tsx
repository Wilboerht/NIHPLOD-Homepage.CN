// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/products",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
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

import ProductsPage from "../products/page";
import NewProductPage from "../products/new/page";

const category = { id: "cat-1", name: "身体护理", slug: "body" };
const product = {
  id: "product-1",
  name: "测试产品",
  nameEn: "Test Product",
  slug: "test-product",
  price: 680,
  capacity: "200ml",
  category,
  image: null,
  published: true,
  order: 0,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

describe("产品管理页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("加载产品列表", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/products") {
        return Promise.resolve({
          products: [product],
          pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        });
      }
      if (url === "/api/admin/categories") return Promise.resolve([category]);
      return Promise.resolve({});
    });

    renderAdminPage(<ProductsPage />);

    expect((await screen.findAllByText("测试产品")).length).toBeGreaterThan(0);
    expect(screen.getByText("产品管理")).toBeInTheDocument();
  });

  it("新增页分类加载失败时阻断并支持重试", async () => {
    apiGetMock.mockRejectedValueOnce(new Error("network"));
    renderAdminPage(<NewProductPage />);

    expect(await screen.findByText("分类列表加载失败，请重试")).toBeInTheDocument();
    apiGetMock.mockResolvedValueOnce([category]);
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));

    expect(await screen.findByText("新增产品")).toBeInTheDocument();
  });
});
