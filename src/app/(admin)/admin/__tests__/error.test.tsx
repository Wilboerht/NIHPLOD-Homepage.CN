// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  pathname: "/admin/messages",
  reportClientError: vi.fn(),
  reloadOnceForChunkError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));
vi.mock("@/lib/client-error-report", () => ({
  reportClientError: (...args: unknown[]) => mocks.reportClientError(...args),
}));
vi.mock("@/lib/chunk-error", () => ({
  reloadOnceForChunkError: (...args: unknown[]) => mocks.reloadOnceForChunkError(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import AdminError from "../error";

describe("管理端错误边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = "/admin/messages";
    mocks.reloadOnceForChunkError.mockReturnValue(false);
  });

  it("展示错误编号、重试与刷新入口并上报", () => {
    const retry = vi.fn();
    const error = Object.assign(new Error("渲染异常"), { digest: "digest-123" });

    render(<AdminError error={error} retry={retry} />);

    expect(screen.getByText("页面加载失败")).toBeInTheDocument();
    expect(screen.getByText(/错误编号：digest-123/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeInTheDocument();
    expect(mocks.reportClientError).toHaveBeenCalledWith({
      error,
      route: "/admin/messages",
      source: "error-boundary",
    });
  });

  it("chunk 错误触发刷新时不重复上报", () => {
    mocks.reloadOnceForChunkError.mockReturnValue(true);

    render(<AdminError error={new Error("Loading chunk 1 failed")} retry={vi.fn()} />);

    expect(mocks.reportClientError).not.toHaveBeenCalled();
  });

  it("路由变化时自动重试恢复", () => {
    const retry = vi.fn();
    const error = new Error("boom");
    const { rerender } = render(<AdminError error={error} retry={retry} />);

    mocks.pathname = "/admin/users";
    rerender(<AdminError error={error} retry={retry} />);

    expect(retry).toHaveBeenCalledTimes(1);
  });
});
