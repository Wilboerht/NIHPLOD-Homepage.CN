import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  hasAdminPermission: vi.fn(),
  checkAdminRateLimit: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    supportConversation: {
      count: mocks.count,
      findFirst: mocks.findFirst,
    },
  },
}));

vi.mock("@/lib/auth", () => ({
  verifyAuth: mocks.verifyAuth,
  checkAdminRateLimit: mocks.checkAdminRateLimit,
}));

vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: mocks.hasAdminPermission,
}));

vi.mock("@/lib/support-conversation-state", () => ({
  getSupportAdminActiveLimit: () => 5,
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { warn: vi.fn(), error: vi.fn() },
}));

import { _clearSupportStreamCacheForTests } from "@/lib/support-conversation-stream-cache";
import { GET } from "../route";

const admin = {
  id: "admin-1",
  email: "admin@example.com",
  name: "客服",
  role: "support",
  permissionOverrides: [],
};

function request() {
  return new NextRequest("http://localhost/api/admin/customer-service/stream");
}

async function readAvailableChunks(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

describe("客服 SSE", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _clearSupportStreamCacheForTests();
    mocks.verifyAuth.mockResolvedValue(admin);
    mocks.hasAdminPermission.mockReturnValue(true);
    mocks.checkAdminRateLimit.mockResolvedValue(null);
    mocks.count.mockResolvedValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("5 秒窗口内跨连接共享全局计数", async () => {
    const first = await GET(request());
    const second = await GET(request());

    await Promise.all([first.body?.cancel(), second.body?.cancel()]);

    // 首个连接：两条全局计数 + 一条当前管理员并发；后续连接只查询当前管理员并发。
    expect(mocks.count).toHaveBeenCalledTimes(4);
  });

  it("周期鉴权失败时发送 session-expired 并关闭连接", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00.000Z"));
    mocks.verifyAuth.mockResolvedValueOnce(admin).mockResolvedValueOnce(null);

    const response = await GET(request());
    await vi.advanceTimersByTimeAsync(31_000);
    const text = await readAvailableChunks(response);

    expect(mocks.verifyAuth).toHaveBeenCalledTimes(2);
    expect(text).toContain("event: session-expired");
  });
});
