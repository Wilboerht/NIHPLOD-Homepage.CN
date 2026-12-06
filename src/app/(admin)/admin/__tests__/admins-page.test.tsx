// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const canMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/admins",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
  ApiError: class ApiError extends Error {},
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    id: "admin-1",
    can: canMock,
    role: "owner",
    permissions: new Set(["admins:read", "admins:write"]),
    loading: false,
    error: false,
    refresh: vi.fn(),
  }),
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

import AdminsPage from "../admins/page";

const admin = {
  id: "admin-2",
  email: "ops@example.com",
  name: "运营小王",
  role: "ops",
  status: "ACTIVE",
  permissions: [],
  totpEnabled: true,
  totpResetRequired: false,
  lastLoginAt: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
};

function mockAdmins() {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/admins") {
      return Promise.resolve({
        admins: [admin],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      });
    }
    return Promise.resolve({});
  });
}

describe("管理员管理页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmins();
    canMock.mockReturnValue(true);
  });

  it("加载管理员列表并展示新增入口", async () => {
    renderAdminPage(<AdminsPage />);

    expect((await screen.findAllByText("ops@example.com")).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /新增管理员/ }).length).toBeGreaterThan(0);
  });

  it("无 admins:write 权限时不展示新增入口", async () => {
    canMock.mockImplementation((permission: string) => permission === "admins:read");
    renderAdminPage(<AdminsPage />);

    expect((await screen.findAllByText("ops@example.com")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /新增管理员/ })).toBeNull();
  });
});
