import { describe, expect, it } from "vitest";
import {
  EMAIL_SYNC_ALERT_GRACE_MS,
  getEmailSyncAlertWhere,
  isEmailSyncAlertRelevant,
  type EmailSyncAlertAccount,
} from "@/lib/email/sync-policy";

const NOW = new Date("2026-12-17T08:00:00.000Z");

function account(overrides: Partial<EmailSyncAlertAccount> = {}): EmailSyncAlertAccount {
  return {
    isEnabled: true,
    lastSyncError: "IMAP 连接超时",
    lastSyncErrorAt: NOW,
    syncFailureCount: 1,
    ...overrides,
  };
}

describe("邮件同步告警宽限", () => {
  it("单次近期失败不进入全局告警", () => {
    expect(isEmailSyncAlertRelevant(account(), NOW)).toBe(false);
  });

  it("连续失败 3 次立即进入全局告警", () => {
    expect(isEmailSyncAlertRelevant(account({ syncFailureCount: 3 }), NOW)).toBe(true);
  });

  it("持续失败满 15 分钟才按时间进入全局告警", () => {
    const failedAt = new Date(NOW.getTime() - EMAIL_SYNC_ALERT_GRACE_MS + 1);
    expect(isEmailSyncAlertRelevant(account({ lastSyncErrorAt: failedAt }), NOW)).toBe(false);

    expect(
      isEmailSyncAlertRelevant(
        account({ lastSyncErrorAt: new Date(NOW.getTime() - EMAIL_SYNC_ALERT_GRACE_MS) }),
        NOW
      )
    ).toBe(true);
  });

  it("成功恢复或账号停用后不告警", () => {
    expect(
      isEmailSyncAlertRelevant(
        account({ lastSyncError: null, lastSyncErrorAt: null, syncFailureCount: 0 }),
        NOW
      )
    ).toBe(false);
    expect(isEmailSyncAlertRelevant(account({ isEnabled: false, syncFailureCount: 3 }), NOW)).toBe(
      false
    );
  });

  it("数据库查询与页面使用同一阈值", () => {
    expect(getEmailSyncAlertWhere(NOW)).toEqual({
      isEnabled: true,
      lastSyncError: { not: null },
      OR: [
        { syncFailureCount: { gte: 3 } },
        { lastSyncErrorAt: { lte: new Date("2026-12-17T07:45:00.000Z") } },
      ],
    });
  });
});
