// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useAdminListQuery } from "../useAdminListQuery";

const apiGetMock = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiGet: (...args: unknown[]) => apiGetMock(...args),
  getApiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));

describe("useAdminListQuery", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
  });

  it("加载成功后返回 data 并结束 loading", async () => {
    apiGetMock.mockResolvedValue({ items: [1] });

    const { result } = renderHook(() =>
      useAdminListQuery<{ items: number[] }>({
        path: "/api/admin/example",
        params: { page: 1 },
      })
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual({ items: [1] });
    expect(result.current.error).toBeNull();
  });

  it("加载失败时返回错误文案并触发 onError", async () => {
    apiGetMock.mockRejectedValue(new Error("boom"));
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useAdminListQuery({
        path: "/api/admin/example",
        params: { page: 1 },
        onError,
      })
    );

    await waitFor(() => expect(result.current.error).toBe("boom"));
    expect(result.current.loading).toBe(false);
    expect(onError).toHaveBeenCalledWith("boom", expect.any(Error));
  });

  it("enabled=false 时不发起请求", async () => {
    const { result } = renderHook(() =>
      useAdminListQuery({
        path: "/api/admin/example",
        params: { page: 1 },
        enabled: false,
      })
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it("refresh 重试后清除错误并更新数据", async () => {
    apiGetMock.mockRejectedValueOnce(new Error("boom"));
    apiGetMock.mockResolvedValueOnce({ items: [2] });

    const { result } = renderHook(() =>
      useAdminListQuery<{ items: number[] }>({
        path: "/api/admin/example",
        params: { page: 1 },
      })
    );

    await waitFor(() => expect(result.current.error).toBe("boom"));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual({ items: [2] });
    expect(result.current.loading).toBe(false);
  });

  it("静默刷新不切换 loading，失败时不更新 error", async () => {
    apiGetMock.mockResolvedValueOnce({ items: [1] });
    apiGetMock.mockRejectedValueOnce(new Error("poll failed"));

    const { result } = renderHook(() =>
      useAdminListQuery<{ items: number[] }>({
        path: "/api/admin/example",
        params: { page: 1 },
      })
    );

    await waitFor(() => expect(result.current.data).toEqual({ items: [1] }));

    await act(async () => {
      await result.current.refresh({ silent: true });
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual({ items: [1] });
  });

  it("refresh 支持临时追加查询参数", async () => {
    apiGetMock.mockResolvedValue({ items: [] });

    const { result } = renderHook(() =>
      useAdminListQuery<{ items: number[] }>({
        path: "/api/admin/example",
        params: { page: 1 },
      })
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    apiGetMock.mockClear();

    await act(async () => {
      await result.current.refresh({ query: { refresh: "1" } });
    });

    expect(apiGetMock).toHaveBeenCalledWith(
      "/api/admin/example",
      { page: 1, refresh: "1" },
      expect.any(Object)
    );
    expect(result.current.error).toBeNull();
  });

  it("快速切换参数时旧响应不会覆盖新数据", async () => {
    let resolveFirst: ((value: { items: string[] }) => void) | undefined;
    let resolveSecond: ((value: { items: string[] }) => void) | undefined;
    apiGetMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );

    const { result, rerender } = renderHook(
      ({ page }: { page: number }) =>
        useAdminListQuery<{ items: string[] }>({
          path: "/api/admin/example",
          params: { page },
        }),
      { initialProps: { page: 1 } }
    );

    await waitFor(() => expect(apiGetMock).toHaveBeenCalledTimes(1));
    rerender({ page: 2 });
    await waitFor(() => expect(apiGetMock).toHaveBeenCalledTimes(2));

    resolveSecond?.({ items: ["second"] });
    resolveFirst?.({ items: ["first"] });

    await waitFor(() => expect(result.current.data).toEqual({ items: ["second"] }));
  });
});
