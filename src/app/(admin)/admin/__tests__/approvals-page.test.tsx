// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/admin/approvals",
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

vi.mock("@/hooks/useFreshTotpConfirm", () => ({
  useFreshTotpConfirm: () => ({ requireFreshTotp: vi.fn(), freshTotpModal: null }),
}));

import ApprovalsPage from "../approvals/page";

const approval = {
  id: "ap-1",
  policyKey: "spent.review.approve",
  action: "spent.review.approve",
  executionMode: "REQUESTER" as const,
  targetType: "spentApplication",
  targetId: "a1",
  targetLabel: "消费补录 · 测试用户",
  targetSnapshot: null,
  payload: {},
  reason: "这是一条测试审批原因",
  requesterId: "admin-2",
  requesterEmail: "ops@example.com",
  requesterName: "运营小王",
  requesterRole: "ops",
  status: "PENDING",
  approverId: null,
  approverEmail: null,
  approverName: null,
  approvedAt: null,
  approvalTotpVerifiedAt: null,
  decisionNote: null,
  executionResult: null,
  executedAt: null,
  error: null,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("审批中心页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/approvals") {
        return Promise.resolve({
          items: [approval],
          counts: { PENDING: 1 },
          expiringSoonCount: 0,
          pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        });
      }
      return Promise.resolve({});
    });
  });

  it("加载审批列表并展示申请原因", async () => {
    renderAdminPage(<ApprovalsPage />);

    expect(await screen.findByText("这是一条测试审批原因")).toBeInTheDocument();
    expect(screen.getByText("审批中心")).toBeInTheDocument();
  });
});
