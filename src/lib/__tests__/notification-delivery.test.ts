import { beforeEach, describe, expect, it, vi } from "vitest";

const upsert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { notificationDeliveryProjection: { upsert } },
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import {
  initializeNotificationDelivery,
  updateNotificationDelivery,
} from "@/lib/notification-delivery";

describe("notification delivery projection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    upsert.mockResolvedValue({});
  });

  it("入队初始化不会覆盖已有状态", async () => {
    await initializeNotificationDelivery({
      idempotencyKey: "event:main",
      groupKey: "event",
      channel: "WECOM",
      eventType: "alert_notification",
    });

    expect(upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "event:main" },
      update: {},
      create: {
        idempotencyKey: "event:main",
        groupKey: "event",
        channel: "WECOM",
        eventType: "alert_notification",
        status: "PENDING",
      },
    });
  });

  it("最终状态按幂等键更新并保留分组", async () => {
    await updateNotificationDelivery({
      idempotencyKey: "event:main",
      groupKey: "event",
      channel: "WECOM",
      eventType: "alert_notification",
      status: "SENT",
      lastError: null,
    });

    expect(upsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "event:main" },
      update: { status: "SENT", lastError: null },
      create: {
        idempotencyKey: "event:main",
        groupKey: "event",
        channel: "WECOM",
        eventType: "alert_notification",
        status: "SENT",
        lastError: null,
      },
    });
  });

  it("入队投影初始化异常不向外抛出，避免阻断 Outbox 主流程", async () => {
    upsert.mockRejectedValue(new Error("database unavailable"));

    await expect(
      initializeNotificationDelivery({
        idempotencyKey: "event:main",
        groupKey: "event",
        channel: "WECOM",
        eventType: "alert_notification",
      })
    ).resolves.toBeUndefined();
  });

  it("投影更新异常不向外抛出，避免触发消息重发", async () => {
    upsert.mockRejectedValue(new Error("database unavailable"));

    await expect(
      updateNotificationDelivery({
        idempotencyKey: "event:main",
        groupKey: "event",
        channel: "WECOM",
        eventType: "alert_notification",
        status: "DEAD",
        lastError: "failed",
      })
    ).resolves.toBeUndefined();
  });
});
