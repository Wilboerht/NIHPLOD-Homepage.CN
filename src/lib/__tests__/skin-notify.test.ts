import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  identityCount: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    externalIdentity: { count: mocks.identityCount },
  },
}));
vi.mock("@/lib/notification-outbox", () => ({
  enqueueNotificationWithResult: mocks.enqueue,
}));
vi.mock("@/lib/miniprogram-notify", () => ({ SKIN_MP_CLIENT_ID: "wechat-mp-skin" }));

import {
  notifySkinLifecycleMessage,
  notifySkinReportReady,
  notifySkinRetestReminder,
} from "@/lib/skin-notify";

const input = {
  userId: "user-1",
  score: 82,
  primaryConcern: "色斑",
  reportUrl: "https://smart.example.com/report/1",
  sessionId: "session-1",
};

describe("skin notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userFindUnique.mockResolvedValue({ wechatOpenId: "openid", status: "ACTIVE" });
    mocks.identityCount.mockResolvedValue(1);
    mocks.enqueue.mockResolvedValue({ id: "outbox-1", created: true });
    vi.stubEnv("WECHAT_TEMPLATE_ID", "official-template");
    vi.stubEnv("MP_SKIN_TEMPLATE_REPORT_READY", "mini-template");
    vi.stubEnv("MP_SKIN_TEMPLATE_RETEST_REMINDER", "retest-template");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("公众号和小程序按同一报告分别幂等入队", async () => {
    const first = await notifySkinReportReady(input);
    const second = await notifySkinReportReady(input);

    expect(first).toMatchObject({ success: true, accepted: true, sent: false, queued: 2 });
    expect(second).toMatchObject({ success: true, accepted: true, sent: false, queued: 2 });
    expect(mocks.enqueue).toHaveBeenCalledTimes(4);
    const firstKeys = mocks.enqueue.mock.calls
      .slice(0, 2)
      .map((call) => call[0].idempotencyKey)
      .sort();
    const secondKeys = mocks.enqueue.mock.calls
      .slice(2)
      .map((call) => call[0].idempotencyKey)
      .sort();
    expect(secondKeys).toEqual(firstKeys);
    expect(firstKeys).toHaveLength(2);
  });

  it("未绑定公众号时仍可为小程序用户入队", async () => {
    mocks.userFindUnique.mockResolvedValue({ wechatOpenId: null, status: "ACTIVE" });

    const result = await notifySkinReportReady(input);

    expect(result).toMatchObject({
      success: true,
      accepted: true,
      sent: false,
      queued: 1,
      reason: "用户未绑定微信",
    });
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue.mock.calls[0][0]).toMatchObject({ channel: "MINIPROGRAM" });
  });

  it("账户不可用时两个渠道都不入队", async () => {
    mocks.userFindUnique.mockResolvedValue({ wechatOpenId: "openid", status: "SUSPENDED" });

    const result = await notifySkinReportReady(input);

    expect(result).toMatchObject({
      accepted: false,
      sent: false,
      queued: 0,
      reason: "用户账户不可用",
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("模板未配置时不创建无效队列记录并返回明确原因", async () => {
    vi.stubEnv("WECHAT_TEMPLATE_ID", "");
    vi.stubEnv("MP_SKIN_TEMPLATE_REPORT_READY", "");

    const result = await notifySkinReportReady(input);

    expect(result).toMatchObject({
      success: true,
      accepted: false,
      sent: false,
      queued: 0,
      reason: "公众号模板未配置",
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("已有幂等记录仍视为已接收，避免调用方反复重试", async () => {
    mocks.enqueue.mockResolvedValue({ id: "existing", created: false });

    const result = await notifySkinReportReady(input);

    expect(result).toMatchObject({ success: true, accepted: true, sent: false, queued: 2 });
  });

  it("单个渠道入队失败时保留另一渠道的实际接收结果", async () => {
    mocks.enqueue
      .mockResolvedValueOnce({ id: "official-outbox", created: true })
      .mockRejectedValueOnce(new Error("mini program queue unavailable"));

    const result = await notifySkinReportReady(input);

    expect(result).toMatchObject({
      success: false,
      accepted: true,
      sent: false,
      queued: 1,
      deliveryIds: ["official-outbox"],
      error: { code: "PARTIAL_NOTIFICATION_ENQUEUE_ERROR" },
    });
  });

  it("复测提醒使用测肤周期作为幂等边界", async () => {
    const accepted = await notifySkinRetestReminder({
      userId: "user-1",
      lastTestAt: "2026-11-26T08:00:00.000Z",
    });

    expect(accepted).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "skin_retest_reminder",
        idempotencyKey: expect.stringContaining("2026-11-26T08:00:00.000Z"),
      })
    );
  });

  it("无测肤小程序身份时不写入复测提醒", async () => {
    mocks.identityCount.mockResolvedValue(0);

    await expect(notifySkinRetestReminder({ userId: "user-1" })).resolves.toBe(false);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("相同外部去重键在不同用户间不会碰撞", async () => {
    await notifySkinReportReady({ ...input, dedupeKey: "shared-key" });
    const firstKeys = mocks.enqueue.mock.calls.map((call) => call[0].idempotencyKey).sort();
    mocks.userFindUnique.mockResolvedValue({ wechatOpenId: "openid-2", status: "ACTIVE" });
    await notifySkinReportReady({ ...input, userId: "user-2", dedupeKey: "shared-key" });
    const secondKeys = mocks.enqueue.mock.calls
      .slice(2)
      .map((call) => call[0].idempotencyKey)
      .sort();

    expect(secondKeys).not.toEqual(firstKeys);
  });

  it("生命周期消息按类型和报告幂等入队", async () => {
    vi.stubEnv("MP_SKIN_TEMPLATE_LIFECYCLE_DAY3", "day3-template");

    const result = await notifySkinLifecycleMessage({
      templateType: "lifecycle_day3",
      userId: "user-1",
      sessionId: "session-1",
      dedupeKey: "lifecycle:day3:session-1:user-1",
      productName: "产品 A",
    });

    expect(result.accepted).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "lifecycle_day3",
        templateKey: "lifecycle_day3",
        idempotencyKey: expect.stringContaining("lifecycle:day3:session-1:user-1"),
      })
    );
  });

  it("只有公众号身份时也可为生命周期通知入队", async () => {
    vi.stubEnv("WECHAT_TEMPLATE_ID_LIFECYCLE_DAY3", "official-day3");
    vi.stubEnv("MP_SKIN_TEMPLATE_LIFECYCLE_DAY3", "");
    mocks.identityCount.mockResolvedValue(0);

    const result = await notifySkinLifecycleMessage({
      templateType: "lifecycle_day3",
      userId: "user-1",
      sessionId: "session-1",
      productName: "产品 A",
    });

    expect(result.accepted).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "WECHAT_TEMPLATE" })
    );
  });

  it("生命周期模板未配置时不入队", async () => {
    const result = await notifySkinLifecycleMessage({
      templateType: "lifecycle_day1",
      userId: "user-1",
    });
    expect(result.accepted).toBe(false);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("换季通知入队携带季节与推荐跳转链接", async () => {
    vi.stubEnv("MP_SKIN_TEMPLATE_SEASON_CHANGE", "season-template");
    vi.stubEnv("WECHAT_TEMPLATE_ID_SEASON_CHANGE", "official-season");

    const result = await notifySkinLifecycleMessage({
      templateType: "season_change",
      userId: "user-1",
      dedupeKey: "season-change:2026:spring:user-1",
      season: "春季",
      recommendUrl: "https://smart.nihplod.cn/season",
    });

    expect(result.accepted).toBe(true);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "season_change",
        payload: expect.objectContaining({
          season: "春季",
          recommendUrl: "https://smart.nihplod.cn/season",
        }),
      })
    );
  });
});
