// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/Toast";
import { ConfirmProvider } from "@/components/ui/ConfirmProvider";
import { ApplicationBoard } from "../applications/ApplicationBoard";

const apiGetMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  apiPatch: vi.fn(),
  ApiError: class ApiError extends Error {
    code?: string;
    status?: number;
  },
  getApiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));

const columns = [
  {
    status: "pending",
    count: 1,
    items: [
      {
        id: "app-1",
        name: "候选人甲",
        phone: "138****8000",
        status: "pending",
        rating: null,
        tags: [],
        updatedAt: "2026-12-17T00:00:00.000Z",
        job: { id: "job-1", title: "护肤顾问" },
        folder: null,
        nextInterviewAt: null,
        nextInterviewMode: null,
      },
    ],
  },
];

function Board({ reloadKey }: { reloadKey: number }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <ApplicationBoard
          filters={{}}
          canWrite
          onOpen={vi.fn()}
          onChanged={vi.fn()}
          reloadKey={reloadKey}
        />
      </ConfirmProvider>
    </ToastProvider>
  );
}

describe("招聘看板数据刷新", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGetMock.mockResolvedValue({ columns });
  });

  it("reloadKey 变化时重新查询看板", async () => {
    const view = render(<Board reloadKey={0} />);
    expect(await screen.findByText("候选人甲")).toBeInTheDocument();
    expect(apiGetMock).toHaveBeenCalledTimes(1);

    view.rerender(<Board reloadKey={1} />);

    await waitFor(() => expect(apiGetMock).toHaveBeenCalledTimes(2));
    expect(apiGetMock).toHaveBeenLastCalledWith(
      "/api/admin/applications/board",
      {},
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it("刷新失败时保留旧卡片并展示内联错误", async () => {
    const view = render(<Board reloadKey={0} />);
    expect(await screen.findByText("候选人甲")).toBeInTheDocument();

    apiGetMock.mockRejectedValueOnce(new Error("网络异常"));
    view.rerender(<Board reloadKey={1} />);

    expect(await screen.findByText("网络异常")).toBeInTheDocument();
    expect(screen.getByText("候选人甲")).toBeInTheDocument();
  });
});
