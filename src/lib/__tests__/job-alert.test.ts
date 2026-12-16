import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

const prismaMock = vi.hoisted(() => ({
  jobApplication: { aggregate: vi.fn(), count: vi.fn() },
  jobInterview: { count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: notifyMock,
}));

import { sendJobPendingReminder } from "@/lib/job-alert";

const NOW = new Date("2026-10-28T01:30:00Z");

describe("sendJobPendingReminder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.jobApplication.aggregate.mockResolvedValue({
      _count: 0,
      _min: { createdAt: null },
    });
    prismaMock.jobApplication.count.mockResolvedValue(0);
    prismaMock.jobInterview.count.mockResolvedValue(0);
  });

  it("没有超时待处理和今日面试时不发送提醒", async () => {
    await sendJobPendingReminder(NOW);

    expect(prismaMock.jobApplication.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "pending" }),
      })
    );
    expect(prismaMock.jobInterview.count).toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("有超时待处理或今日面试时只提醒招聘群", async () => {
    const oldest = new Date(NOW.getTime() - 5 * 24 * 60 * 60 * 1000);
    prismaMock.jobApplication.aggregate.mockResolvedValue({
      _count: 3,
      _min: { createdAt: oldest },
    });
    prismaMock.jobApplication.count.mockResolvedValue(1);
    prismaMock.jobInterview.count.mockResolvedValue(2);

    await sendJobPendingReminder(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "job.pending_reminder",
        ruleKey: "job-pending-reminder:2026-10-28",
        type: "job",
        targetAllowlist: ["jobs"],
        title: "招聘待办提醒（2026-10-28）",
      })
    );
    const content = notifyMock.mock.calls[0][0].lines.join("\n");
    expect(content).toContain("待处理申请超过 24 小时：3 份（最老 5 天）");
    expect(content).toContain("超过 3 天未处理：1 份");
    expect(content).toContain("今日待面试：2 场");
    expect(content).toContain("/admin/applications?status=pending");
  });

  it("仅有今日面试时也会发送，且不包含待处理列表 PII", async () => {
    prismaMock.jobInterview.count.mockResolvedValue(1);

    await sendJobPendingReminder(NOW);

    expect(notifyMock).toHaveBeenCalledTimes(1);
    const content = notifyMock.mock.calls[0][0].lines.join("\n");
    expect(content).toContain("待处理申请超过 24 小时：0 份");
    expect(content).toContain("今日待面试：1 场");
    expect(content).not.toContain("手机号");
    expect(content).not.toContain("简历");
  });
});
