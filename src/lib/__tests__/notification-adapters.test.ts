import { beforeEach, describe, expect, it, vi } from "vitest";

const sendAllMock = vi.hoisted(() => vi.fn());
const sendTargetMock = vi.hoisted(() => vi.fn());
const routingMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/sms", () => ({ sendSMS: vi.fn() }));
vi.mock("@/lib/wechat-template", () => ({
  sendSpentAdjustmentReviewMessage: vi.fn(),
  sendSpentAdjustmentSubmittedMessage: vi.fn(),
}));
vi.mock("@/lib/wechat", () => ({
  sendMiniprogramSubscribeMessage: vi.fn(),
}));
vi.mock("@/lib/wecom", () => ({
  isWecomTargetId: (value: string) =>
    value === "main" || value === "ops" || value === "jobs" || value === "alerts",
  resolveWecomTargets: () => [
    { id: "main", url: "https://example.invalid/main" },
    { id: "ops", url: "https://example.invalid/ops" },
  ],
  sendWecomNotification: (...args: unknown[]) => sendAllMock(...args),
  sendWecomNotificationToTarget: (...args: unknown[]) => sendTargetMock(...args),
}));
vi.mock("@/lib/miniprogram-clients", () => ({ resolveMiniprogramCredentials: vi.fn() }));
vi.mock("@/lib/miniprogram-notify", () => ({ POINTS_MP_CLIENT_ID: "points" }));
vi.mock("@/lib/wecom-events", () => {
  const definitions: Record<string, { defaultTargets: string[] }> = {
    "contact.message": { defaultTargets: ["main", "ops"] },
    "ba.complaint": { defaultTargets: ["main", "ops"] },
    "ba.certificate.issued": { defaultTargets: ["main"] },
  };
  return {
    isWecomEventKey: (value: string) => value in definitions,
    getWecomEventDefinition: (value: string) => definitions[value] ?? null,
    getWecomEventAllowedTargets: (event: { defaultTargets: string[] }) => event.defaultTargets,
  };
});
vi.mock("@/lib/wecom-routing", () => ({
  resolveWecomEventTargets: (...args: unknown[]) => routingMock(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { dispatchNotificationOutbox } from "@/lib/notification-adapters";
import { sendSMS } from "@/lib/sms";

const mockSendSMS = sendSMS as ReturnType<typeof vi.fn>;

function job(payload: Record<string, unknown>, eventType = "contact_message") {
  return {
    id: "outbox-1",
    channel: "WECOM" as const,
    eventType,
    userId: null,
    recipient: null,
    templateKey: null,
    payload,
  };
}

describe("notification adapters WeCom", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendTargetMock.mockResolvedValue({ success: true });
    sendAllMock.mockResolvedValue({ success: true });
  });

  it("无 target 且有 eventKey 时按事件路由重新解析目标", async () => {
    routingMock.mockResolvedValue({
      targets: [
        { id: "main", url: "https://example.invalid/main" },
        { id: "ops", url: "https://example.invalid/ops" },
      ],
      configured: true,
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: [],
    });

    const result = await dispatchNotificationOutbox(
      job({ content: "hello", wecomType: "contact", eventKey: "contact.message" })
    );

    expect(result.ok).toBe(true);
    expect(routingMock).toHaveBeenCalledWith("contact.message", "contact");
    expect(sendTargetMock).toHaveBeenNthCalledWith(1, "hello", "main");
    expect(sendTargetMock).toHaveBeenNthCalledWith(2, "hello", "ops");
    expect(sendAllMock).not.toHaveBeenCalled();
  });

  it("无 target 且事件被静音时跳过", async () => {
    routingMock.mockResolvedValue({
      targets: [],
      configured: true,
      suppressed: true,
      suppressedTargets: ["main"],
      unconfiguredTargets: [],
    });

    const result = await dispatchNotificationOutbox(
      job({ content: "hello", wecomType: "contact", eventKey: "contact.message" })
    );

    expect(result).toMatchObject({ ok: false, skipped: true });
    expect(sendTargetMock).not.toHaveBeenCalled();
    expect(sendAllMock).not.toHaveBeenCalled();
  });

  it("无 target 且没有 eventKey 时保留旧 type 规则", async () => {
    const result = await dispatchNotificationOutbox(job({ content: "hello", wecomType: "ops" }));

    expect(result.ok).toBe(true);
    expect(sendAllMock).toHaveBeenCalledWith("hello", "ops");
  });

  it("有 target 的记录只发送指定目标", async () => {
    const result = await dispatchNotificationOutbox(
      job({ content: "hello", wecomType: "job", target: "jobs" })
    );

    expect(result.ok).toBe(true);
    expect(sendTargetMock).toHaveBeenCalledWith("hello", "jobs");
    expect(routingMock).not.toHaveBeenCalled();
  });

  it("技术告警群的 Outbox 记录按 target 重试", async () => {
    const result = await dispatchNotificationOutbox(
      job({ content: "alert", wecomType: "admin", target: "alerts" })
    );

    expect(result.ok).toBe(true);
    expect(sendTargetMock).toHaveBeenCalledWith("alert", "alerts");
    expect(sendAllMock).not.toHaveBeenCalled();
  });

  it("BA 打假举报的历史 Outbox 记录可以发送到运营群（与主站留言一致）", async () => {
    const result = await dispatchNotificationOutbox(
      job({ content: "ba", wecomType: "ops", target: "ops", eventKey: "ba.complaint" })
    );

    expect(result.ok).toBe(true);
    expect(sendTargetMock).toHaveBeenCalledWith("ba", "ops");
  });

  it("BA 证书的历史 Outbox 记录不会发送到运营群", async () => {
    const result = await dispatchNotificationOutbox(
      job({ content: "ba", wecomType: "ops", target: "ops", eventKey: "ba.certificate.issued" })
    );

    expect(result).toMatchObject({ ok: false, skipped: true });
    expect(sendTargetMock).not.toHaveBeenCalled();
  });

  it("无 eventKey 的历史 BA 证书 Outbox 记录按 type 兜底时跳过运营群", async () => {
    const result = await dispatchNotificationOutbox(
      job({ content: "ba", wecomType: "ops" }, "ba_certificate")
    );

    expect(result.ok).toBe(true);
    expect(sendTargetMock).toHaveBeenCalledTimes(1);
    expect(sendTargetMock).toHaveBeenCalledWith("ba", "main");
    expect(sendAllMock).not.toHaveBeenCalled();
  });
});

describe("notification adapters SMS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("服务商永久拒绝时不再进行无效重试", async () => {
    mockSendSMS.mockResolvedValue({
      success: false,
      error: "短信发送失败 (FailedOperation.PhoneNumberInBlacklist)",
      errorCode: "FailedOperation.PhoneNumberInBlacklist",
      retryable: false,
    });

    const result = await dispatchNotificationOutbox({
      id: "outbox-sms-1",
      channel: "SMS",
      eventType: "password_changed",
      userId: "user-1",
      recipient: { phone: "13800138000" },
      templateKey: "password_changed",
      payload: { time: new Date().toISOString() },
    });

    expect(result).toMatchObject({ ok: false, skipped: true, retryable: false });
  });
});
