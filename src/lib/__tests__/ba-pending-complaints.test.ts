import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown) => fn,
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { getAdminBaPendingComplaints } from "@/lib/ba-pending-complaints";

const BA_KEYS = JSON.stringify([{ project: "ba", key: "ba-test-key", secret: "x".repeat(40) }]);

describe("getAdminBaPendingComplaints", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("INTERNAL_API_KEYS", BA_KEYS);
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("无 BA 举报权限时返回 undefined 且不请求 BA", async () => {
    const value = await getAdminBaPendingComplaints({ role: "hr" });

    expect(value).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("有 BA 举报权限时返回待处理总数", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { total: 7 } }),
    });

    const value = await getAdminBaPendingComplaints({
      role: "hr",
      permissionOverrides: ["ba:complaints:read"],
    });

    expect(value).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("BA 服务异常时降级为 0", async () => {
    fetchMock.mockRejectedValue(new Error("network"));

    const value = await getAdminBaPendingComplaints({
      role: "hr",
      permissionOverrides: ["ba:complaints:write"],
    });

    expect(value).toBe(0);
  });
});
