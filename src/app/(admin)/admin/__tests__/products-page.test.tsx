// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const { apiGetMock, apiPatchMock, apiPostMock } = vi.hoisted(() => ({
  apiGetMock: vi.fn(),
  apiPatchMock: vi.fn(),
  apiPostMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/products",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  apiPatch: (...args: unknown[]) => apiPatchMock(...args),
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

function mockProducts(products = [product]) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/products") {
      return Promise.resolve({
        products,
        pagination: { page: 1, pageSize: 20, total: products.length, totalPages: 1 },
      });
    }
    if (url === "/api/admin/categories") return Promise.resolve([category]);
    return Promise.resolve({});
  });
}

describe("产品管理页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPatchMock.mockResolvedValue({});
    apiPostMock.mockResolvedValue({});
  });

  it("加载产品列表", async () => {
    mockProducts();

    renderAdminPage(<ProductsPage />);

    expect((await screen.findAllByText("测试产品")).length).toBeGreaterThan(0);
    expect(screen.getByText("产品管理")).toBeInTheDocument();
  });

  it("取消发布已上架产品需二次确认", async () => {
    mockProducts();

    renderAdminPage(<ProductsPage />);

    const unpublishButtons = await screen.findAllByRole("button", {
      name: "取消发布 测试产品",
    });
    fireEvent.click(unpublishButtons[0]);

    const dialog = await screen.findByRole("alertdialog", { name: "取消发布产品" });
    expect(apiPatchMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认下架" }));

    await waitFor(() => {
      expect(apiPatchMock).toHaveBeenCalledWith("/api/admin/products/product-1", {
        published: false,
      });
    });
  });

  it("批量取消发布前需二次确认", async () => {
    mockProducts();

    renderAdminPage(<ProductsPage />);

    const checkboxes = await screen.findAllByLabelText("选择 测试产品");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(await screen.findByRole("button", { name: "取消发布" }));

    const dialog = await screen.findByRole("alertdialog", { name: "批量取消发布" });
    expect(apiPostMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认下架" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/api/admin/products/batch", {
        ids: ["product-1"],
        action: "unpublish",
      });
    });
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
