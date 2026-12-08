import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditMock } = vi.hoisted(() => ({
  auditMock: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: auditMock }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { recordAlertDeliveryFailure, recordAlertSent } from "@/lib/notification-audit";

describe("notification-audit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auditMock.mockResolvedValue(true);
  });

  it("记录已发送告警历史", async () => {
    await recordAlertSent({
      title: "定时任务失败",
      type: "admin",
      ruleKey: "cron-failure:test",
      lines: ["- 任务：test"],
      delivery: "sent",
      idempotencyKey: "alert:test",
      targets: ["main"],
    });

    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "admin_alert_sent",
        targetType: "notification",
        targetId: "cron-failure:test",
        outcome: "SUCCESS",
        source: "SYSTEM",
        detail: expect.objectContaining({
          title: "定时任务失败",
          delivery: "sent",
          idempotencyKey: "alert:test",
          targets: ["main"],
        }),
      })
    );
  });

  it("记录入队重试状态", async () => {
    await recordAlertSent({
      title: "运营告警",
      type: "ops",
      ruleKey: null,
      lines: ["- test"],
      delivery: "queued",
    });

    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "admin_alert_sent",
        outcome: "SUCCESS",
        detail: expect.objectContaining({ delivery: "queued" }),
      })
    );
  });

  it("投递失败以 FAILURE 写入历史，并写失败审计", async () => {
    await recordAlertSent({
      title: "发送失败",
      type: "admin",
      ruleKey: "rule-1",
      lines: ["- test"],
      delivery: "failed",
    });
    recordAlertDeliveryFailure("发送失败", "admin", "not configured", "rule-1");

    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "admin_alert_sent",
        outcome: "FAILURE",
        detail: expect.objectContaining({ delivery: "failed" }),
      })
    );
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "alert_delivery_failed",
        targetId: "rule-1",
        outcome: "FAILURE",
        detail: expect.objectContaining({ error: "not configured" }),
      })
    );
  });
});
