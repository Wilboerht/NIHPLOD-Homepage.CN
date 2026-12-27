/**
 * 复测提醒编排测试
 * 覆盖：子站不可达/空名单不发消息；无效条目过滤；有效用户按测肤周期入队
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const mockAdvisorJson = vi.fn();
vi.mock("@/lib/advisor-internal", () => ({
  advisorJson: (...args: unknown[]) => mockAdvisorJson(...args),
}));

const mockNotify = vi.fn();
vi.mock("@/lib/skin-notify", () => ({
  notifySkinRetestReminder: (...args: unknown[]) => mockNotify(...args),
}));

import { sendRetestReminders } from "@/lib/retest-reminder";

describe("sendRetestReminders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNotify.mockResolvedValue(undefined);
  });

  it("子站不可达（advisorJson 返回 null）：抛错并让 cron 显式失败，不静默空跑", async () => {
    mockAdvisorJson.mockResolvedValue(null);

    await expect(sendRetestReminders()).rejects.toThrow("复测候选查询失败");
    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockAdvisorJson).toHaveBeenCalledWith(
      "/api/internal/retest-due",
      expect.objectContaining({
        query: expect.objectContaining({ limit: 500, lookbackDays: 7 }),
        signQuery: true,
      })
    );
  });

  it("空名单：不发消息", async () => {
    mockAdvisorJson.mockResolvedValue({ users: [] });

    const result = await sendRetestReminders();

    expect(result).toEqual({ due: 0, attempted: 0 });
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("过滤无效条目后按用户和测肤周期入队", async () => {
    mockAdvisorJson.mockResolvedValue({
      users: [
        { userId: "user-1", lastTestAt: "2026-09-16T02:30:00.000Z" },
        { userId: "" },
        { bad: true },
      ],
    });

    const result = await sendRetestReminders();

    expect(result).toEqual({ due: 1, attempted: 1 });
    expect(mockNotify).toHaveBeenCalledWith({
      userId: "user-1",
      lastTestAt: "2026-09-16T02:30:00.000Z",
    });
  });

  it("名单附带 lastTestAt 时透传用于幂等", async () => {
    mockAdvisorJson.mockResolvedValue({ users: [{ userId: "user-2", lastTestAt: "x" }] });

    const result = await sendRetestReminders();

    expect(result).toEqual({ due: 1, attempted: 1 });
    expect(mockNotify).toHaveBeenCalledWith({ userId: "user-2", lastTestAt: "x" });
  });

  it("使用回看窗口和游标分页处理全部候选", async () => {
    mockAdvisorJson
      .mockResolvedValueOnce({
        users: [{ userId: "user-1", lastTestAt: "x" }],
        page: { hasMore: true, nextCursor: "cursor-1" },
      })
      .mockResolvedValueOnce({
        users: [{ userId: "user-2", lastTestAt: "y" }],
        page: { hasMore: false },
      });

    const result = await sendRetestReminders();

    expect(result).toEqual({ due: 2, attempted: 2 });
    expect(mockAdvisorJson).toHaveBeenCalledTimes(2);
    expect(mockAdvisorJson.mock.calls[0][0]).toBe("/api/internal/retest-due");
    expect(mockAdvisorJson.mock.calls[0][1]).toMatchObject({
      query: { limit: 500, lookbackDays: 7 },
      signQuery: true,
    });
    expect(mockAdvisorJson.mock.calls[1][0]).toBe("/api/internal/retest-due");
    expect(mockAdvisorJson.mock.calls[1][1]).toMatchObject({
      query: { limit: 500, lookbackDays: 7, cursor: "cursor-1" },
      signQuery: true,
    });
  });
});
