// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { UserDetailDrawer } from "../UserDetailDrawer";

const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    can: () => true,
    role: "owner",
  }),
}));

vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: vi.fn().mockResolvedValue(true), totpModal: null }),
  isTotpRequired: () => false,
}));

vi.mock("@/hooks/useUnsavedChanges", () => ({
  useUnsavedChanges: () => ({
    guard: (run: () => void) => run(),
    confirmClose: (run: () => void) => run(),
    guardClose: (run: () => void) => run(),
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/users",
}));

vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("@/components/admin/UserConsentPanel", () => ({
  UserConsentPanel: () => <div>授权状态测试</div>,
}));

vi.mock("@/components/admin/UserAccountSecurityTools", () => ({
  UserAccountSecurityTools: () => <div>账户安全工具测试</div>,
}));

const detail = {
  user: {
    id: "u1",
    phone: "138****8000",
    phoneVerified: false,
    nickname: "测试用户",
    avatar: null,
    gender: "female",
    status: "ACTIVE",
    membershipLevel: "GOLD",
    totalSpent: 6000,
    silverActivatedAt: "2026-01-01T00:00:00.000Z",
    goldActivatedAt: "2026-06-01T00:00:00.000Z",
    diamondActivatedAt: null,
    wechatOpenId: null,
    wechatUnionId: null,
    birthday: null,
    birthdayLocked: false,
    externalIdentities: [],
    accountDeletion: null,
    createdAt: "2025-01-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  points: {
    available: 1200,
    redemptions: [],
    redemptionTotal: 0,
  },
  addresses: [
    {
      id: "addr-1",
      recipient: "张三",
      phone: "13800008000",
      region: "上海市徐汇区",
      detail: "天钥桥路 325 号 A 栋 908 室",
      isDefault: true,
      createdAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  spentAdjustments: { items: [], total: 0 },
  levelChanges: [
    {
      id: "level-1",
      fromLevel: "SILVER",
      toLevel: "GOLD",
      note: "累计消费升级",
      createdAt: "2026-06-01T00:00:00.000Z",
    },
  ],
  loginAttempts: [
    {
      id: "login-1",
      success: true,
      type: "password",
      ipAddress: "1.2.3.4",
      clientId: null,
      reason: null,
      userAgent: "Test Browser",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/users/u1") return Promise.resolve(detail);
    if (url === "/api/admin/users/u1/points") {
      return Promise.resolve({
        available: 1200,
        items: [],
        pagination: { total: 0, totalPages: 0 },
      });
    }
    return Promise.resolve({});
  });
});

describe("UserDetailDrawer", () => {
  it("概览使用紧凑指标和账号年龄，桌面/移动导航共用当前分区", async () => {
    render(<UserDetailDrawer open userId="u1" onClose={vi.fn()} />);

    expect(await screen.findByText("测试用户")).toBeInTheDocument();
    expect(screen.getByText("账号年龄")).toBeInTheDocument();
    expect(screen.getByText("手机号")).toBeInTheDocument();
    expect(screen.getByText("用户 ID")).toBeInTheDocument();
    expect(screen.queryByText("收货地址")).not.toBeInTheDocument();
    expect(screen.getAllByRole("tablist", { name: "用户详情分区" })).toHaveLength(2);
    expect(screen.getAllByRole("tab", { name: "账户与安全" })).toHaveLength(2);
    expect(screen.getAllByRole("tab", { name: "积分与兑换" })).toHaveLength(2);
  });

  it("切换分区后展示该分区的对齐内容", async () => {
    render(<UserDetailDrawer open userId="u1" onClose={vi.fn()} />);

    await screen.findByText("测试用户");

    fireEvent.click(screen.getAllByRole("tab", { name: "账户与安全" })[0]);
    expect(await screen.findByText("收货地址")).toBeInTheDocument();
    expect(screen.getByText("第三方平台绑定")).toBeInTheDocument();
    expect(screen.getByText("138 0000 8000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增地址" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "新增地址" }));
    expect(await screen.findByText("新增收货地址")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getAllByRole("tab", { name: "积分与兑换" })[0]);
    expect(await screen.findByText("积分流水")).toBeInTheDocument();
    expect(screen.queryByText("收货地址")).not.toBeInTheDocument();
  });
});
