import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadActor: vi.fn(),
  request: vi.fn(),
  notify: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/ba-alert-actor", () => ({
  loadBaAlertActor: (...args: unknown[]) => mocks.loadActor(...args),
}));
vi.mock("@/lib/ba-certificate-proxy", () => ({
  baActorRequest: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldownAsync: (...args: unknown[]) => mocks.notify(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { scanBaComplaintDeadLetterAlerts } from "@/lib/ba-complaint-alert";

const NOW = new Date("2026-12-08T02:00:00Z");

const actor = {
  id: "owner-1",
  email: "owner@test.com",
  name: "Owner",
  role: "owner",
  permissionOverrides: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  mocks.loadActor.mockResolvedValue(actor);
  mocks.notify.mockResolvedValue(undefined);
});

describe("scanBaComplaintDeadLetterAlerts", () => {
  it("存在死信时发送技术告警并包含数量与记录摘要", async () => {
    mocks.request.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          { id: "dead-1", attempts: 5, lastError: "webhook timeout" },
          { id: "dead-2", attempts: 3, lastError: "422" },
        ],
        total: 2,
      },
    });

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, checked: 2, alerted: true });
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "ba.complaint.dead_letter",
        ruleKey: expect.stringMatching(/^ba-complaint-dead-letters:[0-9a-f]{16}$/),
        count: 2,
        title: "BA 举报通知死信待处理",
        lines: expect.arrayContaining([
          "- 当前死信数量：2 条",
          expect.stringContaining("dead-1"),
          expect.stringContaining("webhook timeout"),
          expect.stringContaining("打开 BA 工作台"),
        ]),
      })
    );
  });

  it("无死信时不发送告警", async () => {
    mocks.request.mockResolvedValue({ ok: true, status: 200, data: { items: [], total: 0 } });

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, checked: 0, alerted: false });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("兼容数组与仅 total 的返回结构", async () => {
    mocks.request.mockResolvedValue({
      ok: true,
      status: 200,
      data: [{ id: "dead-array" }],
    });
    await scanBaComplaintDeadLetterAlerts(NOW);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }));

    mocks.notify.mockClear();
    mocks.request.mockResolvedValue({ ok: true, status: 200, data: { total: 4 } });
    await scanBaComplaintDeadLetterAlerts(NOW);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ count: 4 }));
  });

  it("BA 未配置时静默跳过", async () => {
    mocks.request.mockResolvedValue({
      ok: false,
      status: 0,
      code: "NOT_CONFIGURED",
      message: "未配置",
    });

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: false, checked: 0, alerted: false });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("找不到扫描 actor 时发送扫描失败告警", async () => {
    mocks.loadActor.mockResolvedValue(null);

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, alerted: true });
    expect(result.error).toContain("BA_CERTIFICATE_ALERT_ACTOR_EMAIL");
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "ba.complaint.dead_letter_scan_failed",
        ruleKey: "ba-complaint-dead-letter-scan-failed",
        title: "BA 举报死信扫描失败",
        lines: expect.arrayContaining([expect.stringContaining("ba:complaints:read")]),
      })
    );
  });

  it("BA 接口异常时发送扫描失败告警", async () => {
    mocks.request.mockResolvedValue({
      ok: false,
      status: 502,
      code: "UPSTREAM_ERROR",
      message: "BA 服务连接失败",
    });

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, alerted: true, error: "BA 服务连接失败" });
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "ba.complaint.dead_letter_scan_failed",
        title: "BA 举报死信扫描失败",
      })
    );
  });

  it("显式关闭后不请求 BA", async () => {
    vi.stubEnv("BA_COMPLAINT_DEAD_LETTER_ALERT_ENABLED", "false");

    const result = await scanBaComplaintDeadLetterAlerts(NOW);

    expect(result).toMatchObject({ enabled: false, checked: 0, alerted: false });
    expect(mocks.loadActor).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
