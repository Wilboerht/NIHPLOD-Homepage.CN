import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolveMock, sendTargetMock, enqueueMock } = vi.hoisted(() => ({
  resolveMock: vi.fn(),
  sendTargetMock: vi.fn(),
  enqueueMock: vi.fn(),
}));

vi.mock("@/lib/wecom", () => ({
  resolveWecomTargets: (...args: unknown[]) => resolveMock(...args),
  sendWecomNotificationToTarget: (...args: unknown[]) => sendTargetMock(...args),
}));
vi.mock("@/lib/notification-outbox", () => ({
  enqueueNotificationWithResult: (...args: unknown[]) => enqueueMock(...args),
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
  idempotencyKey: "event-1",
  eventType: "alert_notification",
  aggregateType: "alert",
  aggregateId: "rule-1",
};

describe("deliverWecomNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveMock.mockReturnValue([MAIN]);
    sendTargetMock.mockResolvedValue({ success: true });
    enqueueMock.mockResolvedValue({ id: "outbox-1", created: true });
  });

  it("全部目标成功时返回 sent，不入队", async () => {
    resolveMock.mockReturnValue([MAIN, OPS]);

    const result = await deliverWecomNotification(baseInput);

    expect(result.status).toBe("sent");
    expect(result.sent).toEqual(["main", "ops"]);
    expect(result.queued).toEqual([]);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("目标失败时逐 target 入队，返回 queued", async () => {
    resolveMock.mockReturnValue([MAIN, OPS]);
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
        payload: { content: "hello", wecomType: "ops", target: "ops" },
      })
    );
  });

  it("无 webhook 且告警模式时返回 failed，不写空 Outbox", async () => {
    resolveMock.mockReturnValue([]);

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: false });

    expect(result.status).toBe("failed");
    expect(result.configured).toBe(false);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("无 webhook 且业务模式时入队无 target 记录", async () => {
    resolveMock.mockReturnValue([]);

    const result = await deliverWecomNotification({ ...baseInput, enqueueWhenUnconfigured: true });

    expect(result.status).toBe("queued");
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "event-1",
        payload: { content: "hello", wecomType: "ops" },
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
});

describe("enqueueWecomNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveMock.mockReturnValue([MAIN, OPS]);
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
    resolveMock.mockReturnValue([]);

    const result = await enqueueWecomNotification(baseInput);

    expect(result).toEqual({ targets: [], created: false, ids: [] });
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});
