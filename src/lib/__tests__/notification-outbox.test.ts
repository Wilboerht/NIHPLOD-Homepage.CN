import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCreate = vi.fn();
const mockUpdateMany = vi.fn();
const mockQueryRaw = vi.fn();
const mockExecuteRaw = vi.fn();
const mockDeleteMany = vi.fn();
const mockFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    notificationOutbox: {
      create: (...args: unknown[]) => mockCreate(...args),
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
      deleteMany: (...args: unknown[]) => mockDeleteMany(...args),
    },
    $queryRaw: (...args: unknown[]) => mockQueryRaw(...args),
    $executeRaw: (...args: unknown[]) => mockExecuteRaw(...args),
  },
}));

const mockDispatch = vi.fn();
vi.mock("@/lib/notification-adapters", () => ({
  dispatchNotificationOutbox: (...args: unknown[]) => mockDispatch(...args),
}));

const mockAdvisorJson = vi.fn();
vi.mock("@/lib/advisor-internal", () => ({
  advisorJson: (...args: unknown[]) => mockAdvisorJson(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import {
  cleanupNotificationOutbox,
  discardNotificationOutbox,
  enqueueNotification,
  processNotificationOutbox,
  requeueNotificationOutbox,
} from "@/lib/notification-outbox";

describe("notification outbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({ id: "outbox-1" });
    mockFindUnique.mockResolvedValue({
      idempotencyKey: "event-1",
      channel: "WECOM",
      eventType: "alert_notification",
      payload: { target: "alerts" },
    });
    mockDeleteMany.mockResolvedValue({ count: 1 });
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockQueryRaw.mockResolvedValue([]);
    mockExecuteRaw.mockResolvedValue(0);
    mockDispatch.mockResolvedValue({ ok: true });
    mockAdvisorJson.mockResolvedValue({ success: true, enabled: true });
  });

  it("enqueue 写入唯一幂等键", async () => {
    const id = await enqueueNotification({
      idempotencyKey: "event:1:sms",
      channel: "SMS",
      eventType: "test",
      payload: { a: 1 },
      userId: "user-1",
      recipient: { phone: "13800138000" },
    });

    expect(id).toBe("outbox-1");
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: "event:1:sms",
          channel: "SMS",
        }),
      })
    );
  });

  it("claim 后发送成功标记 SENT", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-1",
        idempotencyKey: "event:1",
        channel: "SMS",
        eventType: "test",
        userId: "user-1",
        recipient: { phone: "13800138000" },
        templateKey: "test",
        payload: { a: 1 },
        attempts: 1,
        maxAttempts: 6,
      },
    ]);

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats).toMatchObject({ claimed: 1, sent: 1 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "outbox-1", status: "SENDING" }),
        data: expect.objectContaining({ status: "SENT" }),
      })
    );
  });

  it("重试后仍失败则回到 PENDING 并设置下次时间", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-1",
        idempotencyKey: "event:1",
        channel: "SMS",
        eventType: "test",
        userId: "user-1",
        recipient: { phone: "13800138000" },
        templateKey: "test",
        payload: {},
        attempts: 2,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockResolvedValue({ ok: false, retryable: true, error: "network" });

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats).toMatchObject({ claimed: 1, retried: 1 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          nextAttemptAt: expect.any(Date),
        }),
      })
    );
  });

  it("发送前复核子站偏好：用户已关闭时跳过测肤通知", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-skin",
        idempotencyKey: "skin:1",
        channel: "MINIPROGRAM",
        eventType: "skin_report_ready",
        userId: "user-1",
        recipient: { userId: "user-1" },
        templateKey: "skin_report_ready",
        payload: { sessionId: "s1" },
        attempts: 1,
        maxAttempts: 6,
      },
    ]);
    mockAdvisorJson.mockResolvedValue({ success: true, enabled: false });

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats).toMatchObject({ claimed: 1, skipped: 1, sent: 0 });
    expect(mockAdvisorJson).toHaveBeenCalledWith(
      "/api/internal/notification-preference",
      expect.objectContaining({
        query: { userId: "user-1", topic: "report_ready" },
        signQuery: true,
      })
    );
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "outbox-skin", status: "SENDING" }),
        data: expect.objectContaining({ status: "SKIPPED", lastError: "用户已关闭此类通知" }),
      })
    );
  });

  it("留言通知发送成功后立即清空 payload（PII 脱敏）", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-contact",
        idempotencyKey: "contact:1",
        channel: "WECOM",
        eventType: "contact_message",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "含手机号的留言全文", wecomType: "contact", target: "main" },
        attempts: 1,
        maxAttempts: 6,
      },
    ]);

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats).toMatchObject({ claimed: 1, sent: 1 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "outbox-contact" }),
        data: expect.objectContaining({ status: "SENT", payload: {} }),
      })
    );
  });

  it("留言通知进入 DEAD 时保留 payload，支持管理端重试", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-job",
        idempotencyKey: "job:1",
        channel: "WECOM",
        eventType: "job_application",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "求职通知", wecomType: "job", target: "jobs" },
        attempts: 6,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockResolvedValue({ ok: false, retryable: true, error: "network" });

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats).toMatchObject({ claimed: 1, dead: 1 });
    const deadUpdate = mockUpdateMany.mock.calls.find(
      (call) => call[0]?.where?.id === "outbox-job"
    );
    expect(deadUpdate?.[0]?.data?.status).toBe("DEAD");
    expect(deadUpdate?.[0]?.data?.payload).toBeUndefined();
  });

  it("dispatch 抛异常且达到重试上限时计入 dead，死信告警不漏报", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-crash",
        idempotencyKey: "crash:1",
        channel: "WECOM",
        eventType: "test",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "x" },
        attempts: 6,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockRejectedValue(new Error("adapter crashed"));

    const stats = await processNotificationOutbox({ limit: 10 });

    expect(stats.failed).toBe(1);
    expect(stats.dead).toBe(1);
  });

  it("outbox.dead 告警自身成为死信时不再触发新的死信告警", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-meta-alert",
        idempotencyKey: "alert:meta",
        channel: "WECOM",
        eventType: "alert_notification",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "dead", eventKey: "outbox.dead", target: "alerts" },
        attempts: 6,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockResolvedValue({ ok: false, retryable: true, error: "network" });

    const stats = await processNotificationOutbox();

    expect(stats).toMatchObject({ dead: 1, alertableDead: 0 });
  });

  it("任意 alert_notification 告警自身成为死信时不再触发新的死信告警", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        id: "alert-dead-row",
        idempotencyKey: "alert:webhook-drop",
        channel: "WECOM",
        eventType: "alert_notification",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "alert", eventKey: "webhook.drop", target: "alerts" },
        attempts: 6,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockResolvedValue({ ok: false, retryable: true, error: "network" });

    const stats = await processNotificationOutbox();

    expect(stats).toMatchObject({ dead: 1, alertableDead: 0 });
  });

  it("临时静音延迟投递且返还本次重试额度", async () => {
    const deferredUntil = new Date(Date.now() + 60_000);
    mockQueryRaw.mockResolvedValue([
      {
        id: "outbox-muted",
        idempotencyKey: "muted:1",
        channel: "WECOM",
        eventType: "alert_notification",
        userId: null,
        recipient: null,
        templateKey: null,
        payload: { content: "muted", eventKey: "approval.requested", target: "main" },
        attempts: 2,
        maxAttempts: 6,
      },
    ]);
    mockDispatch.mockResolvedValue({ ok: false, deferredUntil });

    const stats = await processNotificationOutbox();

    expect(stats).toMatchObject({ deferred: 1, retried: 0, dead: 0 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "outbox-muted" }),
        data: expect.objectContaining({
          status: "PENDING",
          attempts: { decrement: 1 },
          nextAttemptAt: deferredUntil,
        }),
      })
    );
  });

  it("敏感通知和普通通知使用不同的保留期", async () => {
    const count = await cleanupNotificationOutbox(180, 7);

    expect(count).toBe(2);
    expect(mockDeleteMany).toHaveBeenCalledTimes(2);
    // 敏感保留：渠道 SMS 或敏感事件合集；短信按 channel 兜底，不再只依赖 eventType
    expect(mockDeleteMany.mock.calls[0][0].where.OR).toEqual(
      expect.arrayContaining([
        { channel: "SMS" },
        { eventType: { in: expect.arrayContaining(["skin_report_ready"]) } },
      ])
    );
    expect(mockDeleteMany.mock.calls[1][0].where.eventType.notIn).toContain("skin_report_ready");
    expect(mockDeleteMany.mock.calls[1][0].where.eventType.notIn).toContain("email_received");
    expect(mockDeleteMany.mock.calls[1][0].where.channel).toEqual({ not: "SMS" });
    // 投影清理只删除超过保留期且无 Outbox/无告警审计引用的孤立行（长期投影保留）
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
  });

  it("重试/丢弃只允许终态", async () => {
    await expect(requeueNotificationOutbox("outbox-1")).resolves.toBe(true);
    await expect(discardNotificationOutbox("outbox-1")).resolves.toBe(true);
    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
  });
});
