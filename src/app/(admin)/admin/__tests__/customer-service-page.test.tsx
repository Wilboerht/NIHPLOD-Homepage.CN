// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const apiGetMock = vi.fn();
const apiPostMock = vi.fn();
const routerReplaceMock = vi.fn();
const searchParamsMock = vi.hoisted(() => ({ current: new URLSearchParams() }));

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: vi.fn(),
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  ApiError: class ApiError extends Error {},
}));

const canMock = vi.fn().mockReturnValue(true);
vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({ can: canMock }),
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
vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplaceMock }),
  useSearchParams: () => searchParamsMock.current,
}));

import CustomerServicePage from "../customer-service/page";

const listItem = {
  id: "c1",
  status: "HUMAN_REQUESTED",
  adminUnreadCount: 2,
  handoffRequestedAt: "2026-12-09T10:00:00.000Z",
  lastMessageAt: "2026-12-09T10:05:00.000Z",
  latestReportId: null,
  user: {
    id: "u1",
    nickname: "张三",
    avatar: null,
    phone: "13800000000",
    status: "ACTIVE",
    membershipLevel: "GOLD",
  },
  lastMessage: {
    senderType: "USER",
    content: "想咨询屏障修护",
    createdAt: "2026-12-09T10:05:00.000Z",
  },
};

const detail = {
  conversation: {
    id: "c1",
    status: "HUMAN_REQUESTED",
    latestReportId: null,
    lastMessageAt: "2026-12-09T10:05:00.000Z",
    lastUserMessageAt: "2026-12-09T10:05:00.000Z",
    lastAdminMessageAt: null,
    handoffRequestedAt: "2026-12-09T10:00:00.000Z",
    assignedAdminId: null,
    adminUnreadCount: 2,
    userUnreadCount: 0,
  },
  user: listItem.user,
  messages: [
    {
      id: "m1",
      senderType: "USER",
      adminId: null,
      content: "你好，我想咨询屏障修护",
      metadata: null,
      createdAt: "2026-12-09T10:05:00.000Z",
    },
  ],
  actions: { canReply: true, canClose: true, canResumeAi: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  searchParamsMock.current = new URLSearchParams();
  apiGetMock.mockImplementation((url: string) => {
    if (url.endsWith("/conversations")) {
      return Promise.resolve({
        items: [listItem],
        pagination: { total: 1 },
        counts: { unread: 2, handoff: 1 },
      });
    }
    if (url.startsWith("/api/admin/customer-service/conversations/c1")) {
      return Promise.resolve(detail);
    }
    return Promise.reject(new Error(`unexpected url: ${url}`));
  });
});

describe("客服工作台页面", () => {
  it("从通知深链读取状态筛选并渲染会话列表", async () => {
    searchParamsMock.current = new URLSearchParams("status=HUMAN_REQUESTED");

    render(<CustomerServicePage />);

    expect(await screen.findByText("张三")).toBeInTheDocument();
    expect(screen.getByText("选择一个会话")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/admin/customer-service/conversations",
      expect.objectContaining({ status: "HUMAN_REQUESTED" })
    );
  });

  it("点击会话后加载详情并展示消息与回复区", async () => {
    render(<CustomerServicePage />);

    fireEvent.click((await screen.findByText("张三")).closest("button")!);

    expect(await screen.findByText("你好，我想咨询屏障修护")).toBeInTheDocument();
    expect(screen.getByLabelText("回复内容")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/admin/customer-service/conversations/c1")
    );
  });

  it("Enter 发送回复，Shift+Enter 换行不发送", async () => {
    render(<CustomerServicePage />);

    fireEvent.click((await screen.findByText("张三")).closest("button")!);
    const textarea = await screen.findByLabelText("回复内容");

    fireEvent.change(textarea, { target: { value: "您好，稍等我看一下" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(apiPostMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/messages"),
      expect.anything()
    );

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() =>
      expect(apiPostMock).toHaveBeenCalledWith(
        "/api/admin/customer-service/conversations/c1/messages",
        expect.objectContaining({
          content: "您好，稍等我看一下",
          clientMessageId: expect.any(String),
          readUpToMessageId: "m1",
        })
      )
    );
  });

  it("测肤报告链接必须携带用户标识", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url.endsWith("/conversations")) {
        return Promise.resolve({
          items: [listItem],
          pagination: { total: 1 },
          counts: { unread: 0, handoff: 0 },
        });
      }
      if (url.startsWith("/api/admin/customer-service/conversations/c1")) {
        return Promise.resolve({
          ...detail,
          conversation: { ...detail.conversation, latestReportId: "session-12345678" },
        });
      }
      return Promise.reject(new Error(`unexpected url: ${url}`));
    });

    render(<CustomerServicePage />);
    fireEvent.click((await screen.findByText("张三")).closest("button")!);

    const link = await screen.findByRole("link", { name: /查看测肤报告/ });
    expect(link).toHaveAttribute(
      "href",
      "/admin/subsites/advisor/reports/session-12345678?userId=u1"
    );
  });

  it("筛选和排序收进一个按钮，仅未读也在筛选面板内", async () => {
    render(<CustomerServicePage />);
    await screen.findByText("张三");

    fireEvent.click(screen.getByRole("button", { name: "打开筛选和排序" }));

    expect(await screen.findByText("筛选与排序")).toBeInTheDocument();
    expect(screen.getByText(/仅未读/)).toBeInTheDocument();
    expect(screen.getByLabelText("会话状态")).toBeInTheDocument();
    expect(screen.getByLabelText("接待归属")).toBeInTheDocument();
    expect(screen.getByLabelText("排序方式")).toBeInTheDocument();
  });

  it("渲染用户发送的图片附件", async () => {
    apiPostMock.mockResolvedValue({});
    apiGetMock.mockImplementation((url: string) => {
      if (url.endsWith("/conversations")) {
        return Promise.resolve({
          items: [listItem],
          pagination: { total: 1 },
          counts: { unread: 0, handoff: 0 },
        });
      }
      if (url.startsWith("/api/admin/customer-service/conversations/c1")) {
        return Promise.resolve({
          ...detail,
          messages: [
            {
              id: "m-img",
              senderType: "USER",
              adminId: null,
              content: "[图片]",
              metadata: null,
              attachments: [
                {
                  id: "att1",
                  type: "image",
                  url: "/api/advisor/chat/media/att1?exp=1&sig=x",
                  width: 100,
                  height: 80,
                },
              ],
              createdAt: "2026-12-09T10:05:00.000Z",
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected url: ${url}`));
    });

    render(<CustomerServicePage />);
    fireEvent.click((await screen.findByText("张三")).closest("button")!);

    expect(await screen.findByAltText("客户发送的图片")).toBeInTheDocument();
    expect(screen.queryByText("[图片]")).not.toBeInTheDocument();
  });
});
