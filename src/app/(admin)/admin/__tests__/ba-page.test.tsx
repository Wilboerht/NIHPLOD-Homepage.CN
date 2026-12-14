// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const canMock = vi.fn();
const requireTotpMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/subsites/ba",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  ApiError: class ApiError extends Error {
    code?: string;
    status?: number;
  },
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    role: "owner",
    permissions: new Set([
      "ba:access",
      "ba:admin",
      "ba:certificates:read",
      "ba:complaints:read",
      "admins:read",
    ]),
    can: canMock,
    loading: false,
    error: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/contexts/AdminSessionContext", () => ({
  useAdminSession: () => ({
    id: "admin-1",
    role: "owner",
    name: "Owner",
    permissions: new Set(["ba:access", "ba:admin"]),
    customized: false,
    can: () => true,
    loading: false,
    redirecting: false,
    error: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/hooks/useTotpConfirm", () => ({
  useTotpConfirm: () => ({ requireTotp: requireTotpMock, totpModal: null }),
  isTotpRequired: () => false,
}));

if (typeof window !== "undefined" && !window.requestAnimationFrame) {
  window.requestAnimationFrame = (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(Date.now()), 0);
  window.cancelAnimationFrame = (handle: number) => window.clearTimeout(handle);
}

import BaSubsiteDashboardPage from "../subsites/ba/page";

const generatedAt = "2026-12-06T08:00:00.000Z";

const dashboard = {
  certificates: { total: 42, valid: 30, pending: 5, expiring30d: 3 },
  complaints: {
    pending: 2,
    investigating: 1,
    resolvedThisMonth: 7,
    recent: [
      {
        id: "complaint-1",
        channel: "抖音",
        contactInfoMasked: "138****8000",
        descriptionPreview: "发现假冒授权证书",
        status: "PENDING" as const,
        evidenceCount: 2,
        handledBy: null,
        createdAt: "2026-12-06T07:30:00.000Z",
        updatedAt: "2026-12-06T07:30:00.000Z",
      },
    ],
  },
  dealers: { total: 12 },
  admins: { total: 4, sso: 3, local: 1 },
  recentAudit: [
    {
      id: "audit-1",
      action: "RENDER_CERTIFICATE_ARTIFACT",
      actorName: "管理员",
      createdAt: "2026-12-06T07:00:00.000Z",
    },
  ],
  emergencyAccount: {
    username: "emergency",
    exists: true,
    enabled: true,
    totpConfigured: true,
    authSource: "local",
    role: "super_admin",
    isBanned: false,
    lastLoginAt: "2026-12-05T08:00:00.000Z",
    tokenVersion: 1,
  },
  generatedAt,
};

const payload = {
  dashboard,
  degraded: false,
  canReadComplaints: true,
  canManageEmergencyAccount: true,
};

function mockOverview(data: unknown = payload) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/api/admin/subsites/ba/overview") return Promise.resolve(data);
    return Promise.resolve({});
  });
}

describe("BA 子站概览页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockReturnValue(true);
    requireTotpMock.mockResolvedValue(true);
    mockOverview();
  });

  it("加载看板并展示核心指标、应急账号与最近记录", async () => {
    renderAdminPage(<BaSubsiteDashboardPage />);

    expect(await screen.findByText("待审证书")).toBeInTheDocument();
    expect(screen.getByText("30 天内到期")).toBeInTheDocument();
    expect(screen.getByText("待处理举报")).toBeInTheDocument();
    expect(screen.getByText("有效证书")).toBeInTheDocument();
    expect(screen.getByText("运行概览")).toBeInTheDocument();
    expect(screen.getByText("运营明细")).toBeInTheDocument();
    expect(screen.getByText("应急账号")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看 最近举报 详情" }));
    expect(await screen.findByText("发现假冒授权证书")).toBeInTheDocument();
    expect(screen.getByText("最近审计")).toBeInTheDocument();
    expect(screen.getByText(/最新：生成证书文件/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /打开 BA 工作台/ })).toHaveAttribute(
      "href",
      expect.stringContaining("/api/admin/auth/sso/start")
    );
    expect(apiGetMock).toHaveBeenCalledWith("/api/admin/subsites/ba/overview");
  });

  it("无举报权限时隐藏举报指标与举报卡片", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/ba/overview") {
        return Promise.resolve({ ...payload, canReadComplaints: false });
      }
      return Promise.resolve({});
    });

    renderAdminPage(<BaSubsiteDashboardPage />);

    expect(await screen.findByText("待审证书")).toBeInTheDocument();
    expect(screen.queryByText("待处理举报")).not.toBeInTheDocument();
    expect(screen.queryByText("最近举报")).not.toBeInTheDocument();
    expect(screen.getByText("最近审计")).toBeInTheDocument();
  });

  it("数据为空时展示空态", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/ba/overview") {
        return Promise.resolve({
          ...payload,
          dashboard: {
            ...dashboard,
            complaints: { ...dashboard.complaints, recent: [] },
            recentAudit: [],
          },
        });
      }
      return Promise.resolve({});
    });

    renderAdminPage(<BaSubsiteDashboardPage />);

    expect(await screen.findByText("暂无举报")).toBeInTheDocument();
    expect(screen.getByText("暂无审计记录")).toBeInTheDocument();
  });

  it("服务降级时展示提示与重试入口，并保留工作台入口", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/ba/overview") {
        return Promise.resolve({
          dashboard: null,
          degraded: true,
          reason: "upstream_error",
          canReadComplaints: true,
          canManageEmergencyAccount: true,
        });
      }
      return Promise.resolve({});
    });

    renderAdminPage(<BaSubsiteDashboardPage />);

    expect(await screen.findByText("BA 服务暂时不可用")).toBeInTheDocument();
    expect(screen.getByText("请稍后重试")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "重试" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /打开 BA 工作台/ })).toBeInTheDocument();
  });

  it("首次加载失败时展示错误态，可重试恢复", async () => {
    apiGetMock.mockRejectedValueOnce(new Error("网络中断"));

    renderAdminPage(<BaSubsiteDashboardPage />);

    expect(await screen.findByText("加载 BA 服务概览失败")).toBeInTheDocument();
    expect(screen.getByText("加载 BA 概览失败，请稍后重试")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("待审证书")).toBeInTheDocument();
  });

  it("刷新失败时保留上次数据并提示数据可能过期", async () => {
    let shouldFail = false;
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/subsites/ba/overview") {
        return shouldFail ? Promise.reject(new Error("接口超时")) : Promise.resolve(payload);
      }
      return Promise.resolve({});
    });

    renderAdminPage(<BaSubsiteDashboardPage />);
    expect(await screen.findByText("待审证书")).toBeInTheDocument();

    shouldFail = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    expect(await screen.findByText("数据可能不是最新")).toBeInTheDocument();
    expect(screen.getByText("待审证书")).toBeInTheDocument();
    expect(screen.getByText("数据可能过期")).toBeInTheDocument();
  });

  it("重置应急密码会调用主站接口并展示一次性密码", async () => {
    apiPostMock.mockResolvedValue({ username: "emergency", password: "Temp-Pass-123" });

    renderAdminPage(<BaSubsiteDashboardPage />);
    expect(await screen.findByText("应急账号")).toBeInTheDocument();
    expect(screen.getByText(/已启用 · TOTP 已配置 · 本地账号/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看 应急账号 详情" }));
    fireEvent.click(screen.getByRole("button", { name: "重置密码" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "应急账号" })).not.toBeInTheDocument();
    });

    const dialog = await screen.findByRole("alertdialog", { name: "重置 BA 应急密码" });
    fireEvent.click(within(dialog).getByRole("button", { name: "重置密码" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith(
        "/api/admin/subsites/ba/emergency-account/reset-password",
        {}
      );
    });
    expect(await screen.findByText("新的应急账号密码")).toBeInTheDocument();
    expect(screen.getByText("Temp-Pass-123")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "我已保存并关闭" }));
    await waitFor(() => {
      expect(screen.queryByText("新的应急账号密码")).not.toBeInTheDocument();
    });
  });
});
