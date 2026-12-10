import { describe, expect, it } from "vitest";
import { buildSystemAlerts, hasDangerAlert } from "@/lib/system-alerts";

describe("buildSystemAlerts", () => {
  it("过滤 0/undefined，并按固定顺序输出五类告警", () => {
    const alerts = buildSystemAlerts({
      failedAccountDeletions: 2,
      webhookFailures: 1,
      cronFailures24h: 0,
      pendingApprovalsExpiringSoon: undefined,
      emailSyncFailures: 3,
    });

    expect(alerts.map((alert) => alert.key)).toEqual([
      "account-deletions",
      "webhooks",
      "email-sync",
    ]);
    expect(alerts.map((alert) => alert.count)).toEqual([2, 1, 3]);
  });

  it("注销失败与通知投递失败为 danger 级，其余为 warning", () => {
    const alerts = buildSystemAlerts({
      failedAccountDeletions: 1,
      webhookFailures: 2,
      cronFailures24h: 3,
      pendingApprovalsExpiringSoon: 4,
      emailSyncFailures: 5,
    });

    expect(alerts.find((alert) => alert.key === "account-deletions")?.severity).toBe("danger");
    expect(alerts.find((alert) => alert.key === "webhooks")?.severity).toBe("danger");
    expect(alerts.find((alert) => alert.key === "cron")?.severity).toBe("warning");
    expect(alerts.find((alert) => alert.key === "cron")?.label).toBe("定时任务失败次数");
    expect(alerts.find((alert) => alert.key === "approvals-expiring")?.severity).toBe("warning");
    expect(alerts.find((alert) => alert.key === "email-sync")?.severity).toBe("warning");
    expect(hasDangerAlert(alerts)).toBe(true);
  });

  it("无告警时返回空数组", () => {
    expect(buildSystemAlerts({})).toEqual([]);
    expect(hasDangerAlert([])).toBe(false);
  });
});
