import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveRoutingMock, sendTargetMock, enqueueMock, updateDeliveryMock, claimDeliveryMock } =
  vi.hoisted(() => ({
    resolveRoutingMock: vi.fn(),
    sendTargetMock: vi.fn(),
    enqueueMock: vi.fn(),
    updateDeliveryMock: vi.fn(),
    claimDeliveryMock: vi.fn(),
  }));

vi.mock("@/lib/wecom-routing", () => ({
  resolveWecomEventTargets: (...args: unknown[]) => resolveRoutingMock(...args),
}));
vi.mock("@/lib/wecom", () => ({
  sendWecomNotificationToTarget: (...args: unknown[]) => sendTargetMock(...args),
}));
vi.mock("@/lib/notification-outbox", () => ({
  enqueueNotificationWithResult: (...args: unknown[]) => enqueueMock(...args),
}));
vi.mock("@/lib/notification-delivery", () => ({
  claimNotificationDelivery: (...args: unknown[]) => claimDeliveryMock(...args),
  updateNotificationDelivery: (...args: unknown[]) => updateDeliveryMock(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { deliverWecomNotification, enqueueWecomNotification } from "@/lib/wecom-delivery";

const MAIN = { id: "main" as const, url: "https://example.invalid/main" };
const OPS = { id: "ops" as const, url: "https://example.invalid/ops" };

const baseInput = {
  content: "hello",
  type: "ops" as const,
  eventKey: "redemption.auto_cancelled" as const,
  idempotencyKey: "event-1",
  eventType: "alert_notification",
  aggregateType: "alert",
  aggregateId: "rule-1",
};

function routing(targets: { id: "main" | "ops" | "jobs" | "alerts"; url: string }[]) {
  return {
    targets,
    configured: targets.length > 0,
    suppressed: false,
    suppressedTargets: [],
    unconfiguredTargets: [],
  };
}

describe("deliverWecomNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveRoutingMock.mockResolvedValue(routing([MAIN]));
    sendTargetMock.mockResolvedValue({ success: true });
    enqueueMock.mockResolvedValue({ id: "outbox-1", created: true });
    updateDeliveryMock.mockResolvedValue(undefined);
    claimDeliveryMock.mockResolvedValue("claimed");
  });

  it("全部目标成功时返回 sent，不入队", async () => {
    resolveRoutingMock.mockResolvedValue(routing([MAIN, OPS]));

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("sent");
    expect(result.sent).toEqual(["main", "ops"]);
    expect(result.queued).toEqual([]);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(updateDeliveryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1:main",
        groupKey: "event-1",
        status: "SENT",
      })
    );
  });

  it("相同幂等键已发送时跳过重复发送", async () => {
    claimDeliveryMock.mockResolvedValue("already_sent");

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("sent");
    expect(result.sent).toEqual(["main"]);
    expect(sendTargetMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("相同幂等键已入队/处理中时不再即时发送", async () => {
    claimDeliveryMock.mockResolvedValue("already_queued");

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("queued");
    expect(result.queued).toEqual(["main"]);
    expect(sendTargetMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("目标失败时逐 target 入队，返回 queued", async () => {
    resolveRoutingMock.mockResolvedValue(routing([MAIN, OPS]));
    sendTargetMock.mockImplementation(async (_content: string, target: string) =>
      target === "main" ? { success: true } : { success: false, error: "http_500" }
    );

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("queued");
    expect(result.sent).toEqual(["main"]);
    expect(result.queued).toEqual(["ops"]);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1:ops",
        channel: "WECOM",
        eventType: "alert_notification",
        payload: {
          content: "hello",
          wecomType: "ops",
          eventKey: "redemption.auto_cancelled",
          target: "ops",
        },
      })
    );
  });

  it("无 webhook 且告警模式时返回 failed，不写空 Outbox", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: false,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: [],
    });

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: false });

    expect(result.status).toBe("failed");
    expect(result.configured).toBe(false);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("无 webhook 且业务模式时入队无 target 记录", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: false,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: [],
    });

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: true });

    expect(result.status).toBe("queued");
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1",
        payload: {
          content: "hello",
          wecomType: "ops",
          eventKey: "redemption.auto_cancelled",
        },
      })
    );
  });

  it("Webhook 已停用等永久配置错误不入队，直接终态 SKIPPED 并返回 failed", async () => {
    sendTargetMock.mockResolvedValue({
      success: false,
      error: "webhook is stopped, hint: [x] (errcode 93004)",
      errorCode: 93004,
      retryable: false,
    });

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("failed");
    expect(result.failed).toEqual([
      { target: "main", error: "webhook is stopped, hint: [x] (errcode 93004)" },
    ]);
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(updateDeliveryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1:main",
        status: "SKIPPED",
        lastError: "webhook is stopped, hint: [x] (errcode 93004)",
      })
    );
  });

  it("入队失败时返回 failed 并携带错误", async () => {
    sendTargetMock.mockResolvedValue({ success: false, error: "http_500" });
    enqueueMock.mockRejectedValue(new Error("db down"));

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("failed");
    expect(result.failed).toEqual([{ target: "main", error: "db down" }]);
  });

  it("事件路由全部静音时返回 suppressed，不发送也不入队", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: true,
      suppressed: true,
      suppressedTargets: ["main", "ops"],
      unconfiguredTargets: [],
    });

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("suppressed");
    expect(result.suppressed).toEqual(["main", "ops"]);
    expect(sendTargetMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("目标已启用但 webhook 未配置时，告警模式返回 suppressed 而不是失败", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: true,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: ["alerts"],
    });

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: false });

    expect(result.status).toBe("suppressed");
    expect(result.suppressed).toEqual(["alerts"]);
    expect(result.configured).toBe(true);
    expect(sendTargetMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("目标已启用但 webhook 未配置时，业务模式仍入队留痕", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: true,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: ["ops"],
    });

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: true });

    expect(result.status).toBe("queued");
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock.mock.calls[0][0].payload).not.toHaveProperty("target");
    expect(sendTargetMock).not.toHaveBeenCalled();
  });
});

describe("enqueueWecomNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    enqueueMock.mockReset();
    resolveRoutingMock.mockResolvedValue(routing([MAIN, OPS]));
    enqueueMock
      .mockResolvedValueOnce({ id: "outbox-1", created: true })
      .mockResolvedValueOnce({ id: "outbox-2", created: false });
  });

  it("按 target 入队并返回是否新建", async () => {
    const result = await enqueueWecomNotification(baseInput);

    expect(result).toEqual({
      targets: ["main", "ops"],
      created: true,
      ids: ["outbox-1", "outbox-2"],
    });
    expect(enqueueMock).toHaveBeenCalledTimes(2);
    expect(enqueueMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        idempotencyKey: "event-1:main",
        payload: expect.objectContaining({ target: "main" }),
      })
    );
    expect(enqueueMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        idempotencyKey: "event-1:ops",
        payload: expect.objectContaining({ target: "ops" }),
      })
    );
  });

  it("无 webhook 时不入队", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: false,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: [],
    });

    const result = await enqueueWecomNotification(baseInput);

    expect(result).toEqual({ targets: [], created: false, ids: [] });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("无 webhook 且显式允许时入队一条无 target 记录", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: false,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: ["jobs"],
    });
    enqueueMock.mockReset();
    enqueueMock.mockResolvedValue({ id: "outbox-unconfigured", created: true });

    const result = await enqueueWecomNotification({
      ...baseInput,
      enqueueWhenUnconfigured: true,
    });

    expect(result).toEqual({ targets: [], created: true, ids: ["outbox-unconfigured"] });
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1",
        payload: expect.not.objectContaining({ target: expect.anything() }),
      })
    );
  });

  it("路由静音时不入队", async () => {
    resolveRoutingMock.mockResolvedValue({
      targets: [],
      configured: true,
      suppressed: true,
      suppressedTargets: ["jobs"],
      unconfiguredTargets: [],
    });

    const result = await enqueueWecomNotification({
      ...baseInput,
      enqueueWhenUnconfigured: true,
    });

    expect(result).toEqual({ targets: [], created: false, ids: [], suppressed: true });
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});
