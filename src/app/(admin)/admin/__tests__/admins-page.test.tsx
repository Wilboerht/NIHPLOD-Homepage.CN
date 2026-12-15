// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const canMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/admins",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: vi.fn(),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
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
  loginLocked: false,
  loginLockoutRemainingMinutes: 0,
};

function mockAdmins(overrides: Partial<typeof admin> = {}) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/admins") {
      return Promise.resolve({
        admins: [{ ...admin, ...overrides }],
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

  it("展示管理员登录锁定状态", async () => {
    mockAdmins({ loginLocked: true, loginLockoutRemainingMinutes: 18 });
    renderAdminPage(<AdminsPage />);

    expect((await screen.findAllByText("ops@example.com")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("登录锁定").length).toBeGreaterThan(0);
    expect(screen.getAllByTitle("登录失败次数过多，剩余 18 分钟").length).toBeGreaterThan(0);
  });

  it("可通过行操作菜单解除管理员登录锁定", async () => {
    mockAdmins({ loginLocked: true, loginLockoutRemainingMinutes: 18 });
    apiPostMock.mockResolvedValue({
      unlocked: true,
      clearedAttempts: 5,
      message: "已解除登录锁定",
    });
    renderAdminPage(<AdminsPage />);

    const trigger = (await screen.findAllByRole("button", { name: /更多操作/ }))[0];
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "解除登录锁定" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/api/admin/admins/admin-2/unlock-login", {});
    });
  });
});
