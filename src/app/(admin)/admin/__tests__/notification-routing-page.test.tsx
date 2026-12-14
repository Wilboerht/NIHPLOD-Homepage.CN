// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const apiGetMock = vi.fn();
const apiPatchMock = vi.fn();
const apiPostMock = vi.fn();
const routerReplaceMock = vi.fn();
const searchParamsMock = vi.hoisted(() => ({ current: new URLSearchParams() }));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: (...args: unknown[]) => apiPatchMock(...args),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
  ApiError: class ApiError extends Error {
    code?: string;
  },
}));

const canMock = vi.fn().mockReturnValue(true);
vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    id: "admin-1",
    can: canMock,
    role: "owner",
    permissions: ["notifications:read", "notifications:write"],
    loading: false,
  }),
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
vi.mock("@/hooks/useFreshTotpConfirm", () => ({
  useFreshTotpConfirm: () => ({
    requireFreshTotp: vi.fn().mockResolvedValue("123456"),
    freshTotpModal: null,
  }),
}));
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/notification-routing",
  useRouter: () => ({ replace: routerReplaceMock }),
  useSearchParams: () => searchParamsMock.current,
}));

import NotificationRoutingPage from "../notification-routing/page";

const targets = [
  {
    target: "main",
    allowed: true,
    defaultEnabled: true,
    configured: true,
    enabled: true,
    mutedUntil: null,
    source: "default",
  },
  {
    target: "ops",
    allowed: true,
    defaultEnabled: true,
    configured: true,
    enabled: true,
    mutedUntil: null,
    source: "default",
  },
  {
    target: "jobs",
    allowed: false,
    defaultEnabled: false,
    configured: true,
    enabled: false,
    mutedUntil: null,
    source: "default",
  },
  {
    target: "alerts",
    allowed: false,
    defaultEnabled: false,
    configured: true,
    enabled: false,
    mutedUntil: null,
    source: "default",
  },
];

const systemTargets = targets.map((target) =>
  target.target === "main"
    ? { ...target, allowed: false, defaultEnabled: false, enabled: false }
    : target.target === "alerts"
      ? { ...target, allowed: true, defaultEnabled: true, enabled: true }
      : { ...target, allowed: false, defaultEnabled: false, enabled: false }
);

const routingData = {
  targets: [
    { id: "main", label: "综合管理群", configured: true },
    { id: "ops", label: "运营群", configured: true },
    { id: "jobs", label: "招聘群", configured: true },
    { id: "alerts", label: "技术告警群", configured: true },
  ],
  events: [
    {
      key: "contact.message",
      label: "新留言",
      description: "官网留言提交",
      category: "business",
      type: "contact",
      critical: false,
      targets,
    },
    {
      key: "cron.failure",
      label: "定时任务失败",
      description: "cron 失败",
      category: "system",
      type: "admin",
      critical: true,
      targets: systemTargets,
    },
    {
      key: "approval.requested",
      label: "新的 Owner 审批",
      description: "提交 Owner 审批申请",
      category: "approval",
      type: "admin",
      critical: true,
      targets,
    },
  ],
  recentOutbox: { items: [], counts: {} },
  capabilities: {
    canWrite: true,
    canManageMain: true,
    canManageCritical: true,
    canTestMain: true,
  },
  now: "2026-12-09T00:00:00.000Z",
};

describe("通知路由页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsMock.current = new URLSearchParams();
    canMock.mockReturnValue(true);
    apiGetMock.mockResolvedValue(routingData);
    apiPatchMock.mockResolvedValue({ success: true });
    apiPostMock.mockResolvedValue({ success: true });
  });

  it("展示事件并提交普通目标开关", async () => {
    render(<NotificationRoutingPage />);

    const table = await screen.findByRole("table", { name: "通知路由事件" });
    expect(within(table).getByText("新留言")).toBeInTheDocument();
    const opsSwitch = within(table).getByRole("switch", { name: "新留言 投递到 ops" });
    fireEvent.click(opsSwitch);

    await waitFor(() => {
      expect(apiPatchMock).toHaveBeenCalledWith("/api/admin/notification-routing", {
        eventKey: "contact.message",
        target: "ops",
        enabled: false,
      });
    });
  });

  it("仍允许综合管理群的 critical 事件展示临时静音入口", async () => {
    render(<NotificationRoutingPage />);

    const table = await screen.findByRole("table", { name: "通知路由事件" });
    expect(within(table).getByText("新的 Owner 审批")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "临时静音" }));
    expect(await screen.findByText("临时静音综合管理群")).toBeInTheDocument();
  });

  it("系统告警不展示综合管理群临时静音，技术告警群可单独开关", async () => {
    render(<NotificationRoutingPage />);

    const table = await screen.findByRole("table", { name: "通知路由事件" });
    expect(within(table).getByText("定时任务失败")).toBeInTheDocument();
    expect(within(table).getByRole("switch", { name: "定时任务失败 投递到 alerts" })).toBeChecked();
  });

  it("非 owner 不可测试综合管理群", async () => {
    apiGetMock.mockResolvedValue({
      ...routingData,
      capabilities: {
        ...routingData.capabilities,
        canManageMain: false,
        canManageCritical: false,
        canTestMain: false,
      },
    });

    render(<NotificationRoutingPage />);

    const testTrigger = await screen.findByRole("button", { name: "测试发送通知" });
    fireEvent.pointerDown(testTrigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const mainTestItem = await screen.findByRole("menuitem", { name: "综合管理群" });
    expect(mainTestItem).toHaveAttribute("data-disabled");
  });

  it("分类、搜索和仅异常筛选写入 URL", async () => {
    render(<NotificationRoutingPage />);
    await screen.findByRole("table", { name: "通知路由事件" });

    fireEvent.change(screen.getByLabelText("筛选事件分类"), {
      target: { value: "system" },
    });
    expect(routerReplaceMock).toHaveBeenCalledWith("/admin/notification-routing?category=system", {
      scroll: false,
    });

    fireEvent.change(screen.getByLabelText("搜索通知事件"), {
      target: { value: "cron" },
    });
    await waitFor(() =>
      expect(routerReplaceMock).toHaveBeenCalledWith(expect.stringContaining("q=cron"), {
        scroll: false,
      })
    );

    fireEvent.click(screen.getByRole("switch", { name: "仅异常" }));
    expect(routerReplaceMock).toHaveBeenCalledWith(expect.stringContaining("abnormal=1"), {
      scroll: false,
    });
  });
});
