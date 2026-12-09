import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, notifyMock, sendMock, retentionMock } = vi.hoisted(() => ({
  prismaMock: {
    auditLog: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    auditLogAnchor: { findFirst: vi.fn() },
  },
  notifyMock: vi.fn(),
  sendMock: vi.fn(),
  retentionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: notifyMock,
  sendAlert: sendMock,
}));
vi.mock("@/lib/audit-integrity", () => ({
  getUtc8DayRange: () => ({ day: "2026-12-08", fromAt: new Date("2026-12-08T00:00:00Z") }),
}));
vi.mock("@/lib/audit-retention", () => ({
  buildRetentionPreview: retentionMock,
  defaultRetentionCutoffs: () => ({}),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import {
  scanAuditAlerts,
  sendAuditDailyDigest,
  sendRetentionEligibilityAlert,
} from "@/lib/audit-alert";

const NOW = new Date("2026-12-08T03:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.auditLog.groupBy.mockResolvedValue([]);
  prismaMock.auditLog.findMany.mockResolvedValue([]);
  prismaMock.auditLog.count.mockResolvedValue(0);
  prismaMock.auditLogAnchor.findFirst.mockResolvedValue({ day: "2099-01-01" });
  retentionMock.mockResolvedValue({
    expectedCount: 0,
    expectedBytes: 0,
    warnings: [],
    previewHash: "hash-1",
  });
});

describe("scanAuditAlerts", () => {
  it("无异常时不发送告警", async () => {
    await scanAuditAlerts(NOW);

    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("管理员认证连续失败达到阈值时告警", async () => {
    prismaMock.auditLog.groupBy.mockResolvedValue([
      {
        actorEmail: "admin@test.com",
        ipAddress: "1.2.3.4",
        _count: { _all: 6 },
      },
    ]);

    await scanAuditAlerts(NOW);

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleKey: "auth-failure-burst",
        type: "admin",
        title: "审计告警：管理员认证连续失败",
        count: 6,
      })
    );
  });

  it("高危操作触发按动作冷却的告警", async () => {
    prismaMock.auditLog.findMany.mockResolvedValue([
      {
        action: "update_admin_permissions",
        actorName: "Owner",
        actorEmail: null,
        targetLabel: "admin-1",
        createdAt: NOW,
      },
    ]);

    await scanAuditAlerts(NOW);

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleKey: "high-risk:update_admin_permissions",
        title: "审计告警：高危操作",
        count: 1,
      })
    );
  });

  it("PENDING 堆积达到阈值时告警", async () => {
    prismaMock.auditLog.count.mockResolvedValue(12);

    await scanAuditAlerts(NOW);

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ ruleKey: "pending-backlog", count: 12 })
    );
  });

  it("审计锚点缺失时告警", async () => {
    prismaMock.auditLogAnchor.findFirst.mockResolvedValue(null);

    await scanAuditAlerts(NOW);

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ ruleKey: "anchor-missing", title: "审计告警：锚点缺失" })
    );
  });
});

describe("sendAuditDailyDigest", () => {
  it("发送带日期幂等键的审计日报", async () => {
    prismaMock.auditLog.count.mockResolvedValue(10);
    prismaMock.auditLog.groupBy.mockResolvedValue([]);

    await sendAuditDailyDigest(NOW);

    expect(sendMock).toHaveBeenCalledWith(
      "audit.daily_digest",
      "admin",
      "审计日报（近 24 小时）",
      expect.arrayContaining(["- 总操作：10"]),
      "audit-digest:2026-12-08"
    );
  });
});

describe("sendRetentionEligibilityAlert", () => {
  it("有到期数据时发送到期提醒", async () => {
    retentionMock.mockResolvedValue({
      expectedCount: 5,
      expectedBytes: 1024,
      warnings: ["warning-1"],
      previewHash: "hash-1",
    });

    await sendRetentionEligibilityAlert(NOW);

    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleKey: "retention-eligible:hash-1",
        type: "admin",
        title: "审计到期提醒",
        count: 5,
      })
    );
  });

  it("无到期数据时不发送", async () => {
    await sendRetentionEligibilityAlert(NOW);

    expect(notifyMock).not.toHaveBeenCalled();
  });
});
