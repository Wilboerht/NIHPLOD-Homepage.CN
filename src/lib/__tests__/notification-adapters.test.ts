import { beforeEach, describe, expect, it, vi } from "vitest";

const sendAllMock = vi.hoisted(() => vi.fn());
const sendTargetMock = vi.hoisted(() => vi.fn());
const routingMock = vi.hoisted(() => vi.fn());
const targetStateMock = vi.hoisted(() => vi.fn());
const overridesMock = vi.hoisted(() => vi.fn());
const officialTemplateMock = vi.hoisted(() => vi.fn());
const miniProgramMock = vi.hoisted(() => vi.fn());
const identityMock = vi.hoisted(() => vi.fn());
const credentialMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/sms", () => ({ sendSMS: vi.fn() }));
vi.mock("@/lib/wechat-template", () => ({
  sendSpentAdjustmentReviewMessage: vi.fn(),
  sendSpentAdjustmentSubmittedMessage: vi.fn(),
  sendWechatTemplateMessage: (...args: unknown[]) => officialTemplateMock(...args),
  sendWechatLifecycleTemplateMessage: (...args: unknown[]) => officialTemplateMock(...args),
}));
vi.mock("@/lib/wechat", () => ({
  sendMiniprogramSubscribeMessage: (...args: unknown[]) => miniProgramMock(...args),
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
vi.mock("@/lib/miniprogram-clients", () => ({
  resolveMiniprogramCredentials: (...args: unknown[]) => credentialMock(...args),
}));
vi.mock("@/lib/miniprogram-notify", () => ({
  POINTS_MP_CLIENT_ID: "points",
  SKIN_MP_CLIENT_ID: "skin",
}));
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
  getWecomEventTargetState: (...args: unknown[]) => targetStateMock(...args),
  getWecomRouteOverrides: (...args: unknown[]) => overridesMock(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { externalIdentity: { findMany: (...args: unknown[]) => identityMock(...args) } },
}));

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
    overridesMock.mockResolvedValue([]);
    targetStateMock.mockReturnValue({ enabled: true, source: "default", mutedUntil: null });
    officialTemplateMock.mockResolvedValue({ success: true, sent: true });
    miniProgramMock.mockResolvedValue({ ok: true, errcode: 0 });
    identityMock.mockResolvedValue([{ subjectId: "skin-openid" }]);
    credentialMock.mockReturnValue({ appId: "wx-skin", appSecret: "secret" });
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
  it("target 返回永久配置错误（如 webhook stopped）时跳过而非重试", async () => {
    sendTargetMock.mockResolvedValue({
      success: false,
      error: "webhook is stopped, hint: [x] (errcode 93004)",
      errorCode: 93004,
      retryable: false,
    });

    const result = await dispatchNotificationOutbox(
      job({ content: "alert", wecomType: "admin", target: "alerts" })
    );

    expect(result).toMatchObject({ ok: false, skipped: true, retryable: false });
  });

  it("已按 target 入队的记录在路由关闭后不再发送", async () => {
    targetStateMock.mockReturnValue({ enabled: false, source: "override", mutedUntil: null });

    const result = await dispatchNotificationOutbox(
      job({ content: "hello", wecomType: "contact", target: "ops", eventKey: "contact.message" })
    );

    expect(result).toMatchObject({ ok: false, skipped: true });
    expect(sendTargetMock).not.toHaveBeenCalled();
  });

  it("已按 target 入队的记录在临时静音期间延迟到恢复时间", async () => {
    const mutedUntil = "2026-12-26T12:00:00.000Z";
    targetStateMock.mockReturnValue({ enabled: false, source: "muted", mutedUntil });

    const result = await dispatchNotificationOutbox(
      job({ content: "hello", wecomType: "contact", target: "main", eventKey: "contact.message" })
    );

    expect(result).toMatchObject({ ok: false, deferredUntil: new Date(mutedUntil) });
    expect(sendTargetMock).not.toHaveBeenCalled();
  });
});

describe("notification adapters skin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    officialTemplateMock.mockResolvedValue({ success: true, sent: true });
    miniProgramMock.mockResolvedValue({ ok: true, errcode: 0 });
    identityMock.mockResolvedValue([{ subjectId: "skin-openid" }]);
    credentialMock.mockReturnValue({ appId: "wx-skin", appSecret: "secret" });
  });

  it("公众号报告完成通知复用现有模板发送器", async () => {
    const result = await dispatchNotificationOutbox({
      id: "skin-official",
      channel: "WECHAT_TEMPLATE",
      eventType: "skin_report_ready",
      userId: "user-1",
      recipient: null,
      templateKey: "skin_report_ready",
      payload: { score: 82, primaryConcern: "色斑", reportUrl: "https://example.com/report" },
    });

    expect(result).toMatchObject({ ok: true });
    expect(officialTemplateMock).toHaveBeenCalledWith({
      userId: "user-1",
      score: 82,
      primaryConcern: "色斑",
      reportUrl: "https://example.com/report",
    });
  });

  it("公众号永久模板错误直接进入 SKIPPED", async () => {
    officialTemplateMock.mockResolvedValue({
      success: false,
      sent: false,
      error: { code: "WECHAT_API_ERROR", message: "invalid template", providerCode: 40037 },
    });

    const result = await dispatchNotificationOutbox({
      id: "skin-official",
      channel: "WECHAT_TEMPLATE",
      eventType: "skin_report_ready",
      userId: "user-1",
      recipient: null,
      templateKey: "skin_report_ready",
      payload: { score: 82, primaryConcern: "色斑", reportUrl: "https://example.com/report" },
    });

    expect(result).toMatchObject({ ok: false, skipped: true, retryable: false });
  });

  it("小程序报告完成通知使用测肤身份和会话链接", async () => {
    vi.stubEnv("MP_SKIN_TEMPLATE_REPORT_READY", "skin-template");

    const result = await dispatchNotificationOutbox({
      id: "skin-mini",
      channel: "MINIPROGRAM",
      eventType: "skin_report_ready",
      userId: "user-1",
      recipient: null,
      templateKey: "skin_report_ready",
      payload: { sessionId: "session 1" },
    });

    expect(result).toMatchObject({ ok: true });
    expect(credentialMock).toHaveBeenCalledWith("skin");
    expect(identityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ identityNamespace: "skin" }),
      })
    );
    expect(miniProgramMock).toHaveBeenCalledWith(
      expect.objectContaining({
        openid: "skin-openid",
        templateId: "skin-template",
        page: "pages/result/result?sessionId=session%201",
      })
    );
  });
  it("小程序永久参数错误不再重试", async () => {
    vi.stubEnv("MP_SKIN_TEMPLATE_REPORT_READY", "skin-template");
    miniProgramMock.mockResolvedValue({ ok: false, errcode: 47003, errmsg: "invalid data" });

    const result = await dispatchNotificationOutbox({
      id: "skin-mini",
      channel: "MINIPROGRAM",
      eventType: "skin_report_ready",
      userId: "user-1",
      recipient: null,
      templateKey: "skin_report_ready",
      payload: { sessionId: "session-1" },
    });

    expect(result).toMatchObject({ ok: false, skipped: true, retryable: false });
  });

  it("生命周期消息使用测肤身份和对应模板", async () => {
    vi.stubEnv("MP_SKIN_TEMPLATE_LIFECYCLE_DAY3", "day3-template");
    const result = await dispatchNotificationOutbox({
      id: "skin-lifecycle",
      channel: "MINIPROGRAM",
      eventType: "lifecycle_day3",
      userId: "user-1",
      recipient: null,
      templateKey: "lifecycle_day3",
      payload: { sessionId: "session-1", productName: "产品 A" },
    });

    expect(result).toMatchObject({ ok: true });
    expect(credentialMock).toHaveBeenCalledWith("skin");
    expect(miniProgramMock).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: "day3-template" })
    );
  });

  it("公众号生命周期消息调用独立生命周期发送器", async () => {
    const result = await dispatchNotificationOutbox({
      id: "skin-official-lifecycle",
      channel: "WECHAT_TEMPLATE",
      eventType: "lifecycle_day3",
      userId: "user-1",
      recipient: null,
      templateKey: "lifecycle_day3",
      payload: { productName: "产品 A" },
    });
    expect(result).toMatchObject({ ok: true });
    expect(officialTemplateMock).toHaveBeenCalledWith(
      expect.objectContaining({ templateType: "lifecycle_day3", userId: "user-1" })
    );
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
