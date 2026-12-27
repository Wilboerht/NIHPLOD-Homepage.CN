import { describe, expect, it } from "vitest";
import {
  applySystemAlertDismissals,
  buildSystemAlerts,
  hasDangerAlert,
  isSystemAlertKey,
} from "@/lib/system-alerts";

describe("buildSystemAlerts", () => {
  it("过滤 0/undefined，并按固定顺序输出告警", () => {
    const alerts = buildSystemAlerts({
      failedAccountDeletions: 2,
      notificationFailures: 4,
      webhookFailures: 1,
      cronFailures24h: 0,
      pendingApprovalsExpiringSoon: undefined,
      emailSendFailures: 2,
      emailSyncFailures: 3,
    });

    expect(alerts.map((alert) => alert.key)).toEqual([
      "account-deletions",
      "notification-outbox",
      "webhooks",
      "email-send",
      "email-sync",
    ]);
    expect(alerts.map((alert) => alert.count)).toEqual([2, 4, 1, 2, 3]);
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

describe("applySystemAlertDismissals", () => {
  const alerts = buildSystemAlerts({ cronFailures24h: 3, emailSyncFailures: 2 });

  it("计数未超过忽略快照时隐藏", () => {
    const filtered = applySystemAlertDismissals(alerts, [{ alertKey: "cron", count: 3 }]);
    expect(filtered.map((alert) => alert.key)).toEqual(["email-sync"]);
  });

  it("计数继续增长时重新出现", () => {
    const filtered = applySystemAlertDismissals(alerts, [{ alertKey: "cron", count: 2 }]);
    expect(filtered.map((alert) => alert.key)).toEqual(["cron", "email-sync"]);
  });

  it("无忽略记录时原样返回", () => {
    expect(applySystemAlertDismissals(alerts, []).map((alert) => alert.key)).toEqual([
      "cron",
      "email-sync",
    ]);
  });

  it("同一告警存在多条忽略快照时取最大 count，不被较旧快照覆盖", () => {
    const filtered = applySystemAlertDismissals(alerts, [
      { alertKey: "cron", count: 3 },
      { alertKey: "cron", count: 1 },
    ]);
    expect(filtered.map((alert) => alert.key)).toEqual(["email-sync"]);
  });
});

describe("isSystemAlertKey", () => {
  it("只接受已定义的告警 key", () => {
    expect(isSystemAlertKey("cron")).toBe(true);
    expect(isSystemAlertKey("unknown")).toBe(false);
  });
});
