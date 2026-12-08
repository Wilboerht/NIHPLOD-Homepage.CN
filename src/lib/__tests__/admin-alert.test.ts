/**
 * 管理端系统告警测试：定时任务失败、Webhook 放弃、队列积压、安全事件。
 * 投递/冷却/历史由 alert-notify 单测覆盖，这里只验证业务告警的触发与内容。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  webhookDeliveryFailure: { count: vi.fn() },
  backchannelLogoutFailure: { count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: notifyMock,
}));

import {
  notifyAccountDeletionFailure,
  notifyCronFailure,
  notifyReconciliationTaskFailure,
  notifyWebhookFailureDrop,
  scanWebhookFailureQueues,
} from "@/lib/admin-alert";

function lastNotification() {
  return notifyMock.mock.calls.at(-1)?.[0] as {
    ruleKey: string;
    type: string;
    title: string;
    lines: string[];
  };
}

describe("admin-alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.webhookDeliveryFailure.count.mockResolvedValue(0);
    prismaMock.backchannelLogoutFailure.count.mockResolvedValue(0);
  });

  it("手动触发的定时任务失败不发通知", async () => {
    notifyCronFailure("Test Task", "manual", "boom");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("cron 触发的定时任务失败发送综合管理群告警", async () => {
    notifyCronFailure("Test Task", "cron", "boom");

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("admin");
    expect(payload.ruleKey).toBe("cron-failure:Test Task");
    expect(payload.title).toBe("定时任务失败");
    expect(payload.lines.join("\n")).toContain("Test Task");
    expect(payload.lines.join("\n")).toContain("boom");
  });

  it("Webhook 重试耗尽发送放弃告警", async () => {
    notifyWebhookFailureDrop({
      kind: "profile_update",
      clientId: "client-1",
      userId: "user-1",
      attempts: 10,
      error: "http_500",
    });

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.type).toBe("admin");
    expect(payload.title).toBe("Webhook 投递已放弃");
    expect(payload.lines.join("\n")).toContain("client-1");
    expect(payload.lines.join("\n")).toContain("10 次");
  });

  it("失败队列非空时发送堆积告警", async () => {
    prismaMock.webhookDeliveryFailure.count.mockResolvedValueOnce(4).mockResolvedValueOnce(1);
    prismaMock.backchannelLogoutFailure.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0);

    await scanWebhookFailureQueues();

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.title).toBe("Webhook 投递失败堆积");
    expect(payload.lines.join("\n")).toContain("4 条");
    expect(payload.lines.join("\n")).toContain("2 条");
  });

  it("注销失败达到上限时发送脱敏用户告警", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ nickname: null, phone: "13800138000" });

    notifyAccountDeletionFailure({
      requestId: "req-1",
      userId: "user-1",
      attempts: 5,
      error: "subsite purge failed",
    });

    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalledTimes(1));
    const payload = lastNotification();
    expect(payload.type).toBe("admin");
    expect(payload.title).toBe("账号注销执行失败");
    expect(payload.lines.join("\n")).toContain("138****8000");
    expect(payload.lines.join("\n")).toContain("5 次");
  });

  it("对账任务执行异常发送专用告警", async () => {
    notifyReconciliationTaskFailure("db timeout");

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const payload = lastNotification();
    expect(payload.title).toBe("财务对账任务异常");
    expect(payload.ruleKey).toBe("reconciliation-task-failed");
    expect(payload.lines.join("\n")).toContain("db timeout");
  });
});
