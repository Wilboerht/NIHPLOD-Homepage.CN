// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const apiPostMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiPost: (...args: unknown[]) => apiPostMock(...args),
}));

import { reportClientError } from "../client-error-report";

describe("client-error-report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPostMock.mockResolvedValue({});
  });

  it("上报错误详情并截断堆栈", () => {
    const error = Object.assign(new Error("渲染异常"), { digest: "abc123" });
    error.stack = Array.from({ length: 10 }, (_, index) => `line ${index}`).join("\n");

    reportClientError({ error, route: "/admin/messages", source: "error-boundary" });

    expect(apiPostMock).toHaveBeenCalledWith(
      "/api/admin/client-errors",
      expect.objectContaining({
        name: "Error",
        message: "渲染异常",
        digest: "abc123",
        route: "/admin/messages",
        source: "error-boundary",
        stack: expect.stringMatching(/line 4$/),
      }),
      { timeoutMs: 5000 }
    );
    expect(apiPostMock.mock.calls[0][1].stack).not.toContain("line 5");
  });

  it("短时间内的相同错误只上报一次", () => {
    const error = new Error("重复渲染异常");

    reportClientError({ error });
    reportClientError({ error });
    reportClientError({ error });

    expect(apiPostMock).toHaveBeenCalledTimes(1);
  });

  it("上报失败时静默降级", () => {
    apiPostMock.mockRejectedValue(new Error("network"));

    expect(() => reportClientError({ error: new Error("boom") })).not.toThrow();
  });
});
