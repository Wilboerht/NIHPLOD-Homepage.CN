// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { renderAdminPage } from "./test-helpers";

const apiGetMock = vi.fn();
const apiPatchMock = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useSearchParams: () => mockSearchParams,
  usePathname: () => "/admin/applications",
}));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: (...args: unknown[]) => apiPatchMock(...args),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
  ApiError: class ApiError extends Error {
    code?: string;
    status?: number;
  },
  getApiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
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

import ApplicationsPage from "../applications/page";

const job = {
  id: "job-1",
  title: "护肤品高级分销经理",
  titleEn: "Senior Distribution Manager",
  location: "上海",
  type: "fulltime",
};

const application = {
  id: "app-1",
  userId: "user-1",
  jobId: "job-1",
  name: "梅先生",
  phone: "186****3228",
  hasResume: true,
  resumeFileName: "梅先生.pdf",
  resumeSize: 1024,
  jobTitleSnapshot: "护肤品高级分销经理（上海）",
  status: "reviewed",
  notes: "沟通顺畅",
  folderId: "f1",
  rating: 4,
  tags: ["沟通优秀", "渠道资源"],
  source: "官网",
  createdAt: "2026-06-16T08:59:00.000Z",
  updatedAt: "2026-10-25T02:07:00.000Z",
  canViewSensitive: true,
  job,
  folder: { id: "f1", name: "初筛通过" },
  interviews: [],
  events: [],
};

const detail = {
  ...application,
  interviews: [
    {
      id: "i1",
      scheduledAt: "2026-12-08T06:00:00.000Z",
      durationMinutes: 45,
      mode: "VIDEO",
      locationOrLink: "腾讯会议 123-456-789",
      interviewer: "Hank",
      note: null,
      result: "PENDING",
    },
  ],
  events: [],
};

let detailResponse = detail;

describe("简历管理页面", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    detailResponse = detail;
    apiPatchMock.mockResolvedValue({ updatedAt: "2026-12-17T00:00:00.000Z" });
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/api/admin/application-folders") {
        return Promise.resolve([{ id: "f1", name: "初筛通过", applicationCount: 1 }]);
      }
      if (url === "/api/admin/jobs") {
        return Promise.resolve({ items: [job], pagination: { total: 1, totalPages: 1 } });
      }
      if (url === "/api/admin/applications/app-1") return Promise.resolve(detailResponse);
      if (url === "/api/admin/applications/board") {
        const pendingApplication = { ...application, status: "pending" };
        return Promise.resolve({
          columns: [
            {
              status: "pending",
              count: 1,
              items: [pendingApplication],
            },
          ],
        });
      }
      if (url === "/api/admin/applications") {
        return Promise.resolve({
          items: [application],
          pagination: { total: 1 },
          pendingCount: 1,
        });
      }
      return Promise.resolve({});
    });
  });

  it("打开详情后回填候选人评价，并标记当前状态/分类", async () => {
    renderAdminPage(<ApplicationsPage />);

    const viewButtons = await screen.findAllByRole("button", { name: "查看 梅先生 的简历" });
    viewButtons[0].click();

    expect(await screen.findByText("简历详情")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("评级")).toHaveValue("4"));
    expect(screen.getByText("梅先生.pdf")).toBeInTheDocument();
    expect(screen.getByText("1 KB")).toBeInTheDocument();
    expect(screen.getByLabelText("标签（逗号分隔）")).toHaveValue("沟通优秀, 渠道资源");
    expect(screen.getByLabelText("来源")).toHaveValue("官网");
    expect(screen.getByText("暂无记录")).toBeInTheDocument();

    const statusGroup = screen.getByRole("group", { name: "更新申请状态" });
    expect(within(statusGroup).getByRole("button", { name: "初筛通过" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const folderGroup = screen.getByRole("group", { name: "申请分类" });
    expect(within(folderGroup).getByRole("button", { name: "初筛通过" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("看板打开待处理详情并自动初筛后刷新看板", async () => {
    mockSearchParams = new URLSearchParams("view=board");
    detailResponse = { ...detail, status: "pending" };
    apiPatchMock.mockResolvedValue({
      ...detailResponse,
      status: "reviewed",
      updatedAt: "2026-12-17T00:00:00.000Z",
    });

    renderAdminPage(<ApplicationsPage />);

    const candidate = await screen.findByText("梅先生");
    candidate.closest("button")?.click();

    await waitFor(() => expect(apiPatchMock).toHaveBeenCalled());
    await waitFor(() => {
      const boardRequests = apiGetMock.mock.calls.filter(
        ([url]) => url === "/api/admin/applications/board"
      );
      expect(boardRequests.length).toBeGreaterThanOrEqual(2);
    });
  });
});
