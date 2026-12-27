import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  const afterCallbacks: Array<() => unknown> = [];
  return {
    afterCallbacks,
    rateLimit: vi.fn(),
    getClientIP: vi.fn(),
    findDuplicate: vi.fn(),
    createMessage: vi.fn(),
    createConsentEvent: vi.fn(),
    formatContactToWecom: vi.fn(),
    sendWithFallback: vi.fn(),
    validateCSRFToken: vi.fn(),
    resolveUserId: vi.fn(),
  };
});

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (callback: () => unknown) => {
      mocks.afterCallbacks.push(callback);
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  default: {
    contactMessage: { findFirst: mocks.findDuplicate, create: mocks.createMessage },
    consentEvent: { create: mocks.createConsentEvent },
  },
}));
vi.mock("@/lib/wecom", () => ({
  formatContactToWecom: mocks.formatContactToWecom,
}));
vi.mock("@/lib/wecom-notify", () => ({
  sendWecomWithOutboxFallback: mocks.sendWithFallback,
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: mocks.rateLimit,
  getClientIP: mocks.getClientIP,
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: mocks.validateCSRFToken,
  csrfForbiddenResponse: () => new Response("csrf", { status: 403 }),
}));
vi.mock("@/lib/record-account-links", () => ({
  resolveAuthenticatedUserIdForPhone: mocks.resolveUserId,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

const validPayload = {
  name: "张三",
  phone: "13800138000",
  content: "这是一条测试留言内容",
  type: "consultation",
  location: "上海市",
  consent: true,
  website: "",
};

function jsonRequest(payload: unknown) {
  return new NextRequest("http://localhost/api/contact", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("POST /api/contact", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.afterCallbacks.length = 0;
    mocks.rateLimit.mockResolvedValue({ success: true });
    mocks.getClientIP.mockReturnValue("1.2.3.4");
    mocks.validateCSRFToken.mockReturnValue(true);
    mocks.resolveUserId.mockResolvedValue(null);
    mocks.findDuplicate.mockResolvedValue(null);
    mocks.createMessage.mockResolvedValue({ id: "msg-1" });
    mocks.createConsentEvent.mockResolvedValue({ id: "consent-1" });
    mocks.formatContactToWecom.mockReturnValue("msg");
    mocks.sendWithFallback.mockResolvedValue(undefined);
  });

  it("非法 JSON 请求体返回 400 而非 500", async () => {
    const request = new NextRequest("http://localhost/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("INVALID_JSON");
  });

  it("缺少留言类型时返回 400（与前端必填一致）", async () => {
    // JSON.stringify 会丢弃 undefined 字段，模拟请求中缺少 type
    const response = await POST(jsonRequest({ ...validPayload, type: undefined }));

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("INVALID_PARAMS");
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it("蜜罐命中时静默成功且不写库", async () => {
    const response = await POST(jsonRequest({ ...validPayload, website: "https://spam.example" }));

    expect(response.status).toBe(200);
    expect(mocks.createMessage).not.toHaveBeenCalled();
  });

  it("同手机号同内容 5 分钟内重复提交直接返回成功，不重复入库", async () => {
    mocks.findDuplicate.mockResolvedValue({ id: "msg-existing" });

    const response = await POST(jsonRequest(validPayload));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(mocks.createMessage).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });

  it("正常提交保存 location，并在响应后通过 Outbox 兜底通知", async () => {
    const response = await POST(jsonRequest(validPayload));

    expect(response.status).toBe(200);
    expect(mocks.createMessage).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "张三",
        phone: "13800138000",
        type: "consultation",
        location: "上海市",
      }),
    });
    expect(mocks.sendWithFallback).not.toHaveBeenCalled();
    expect(mocks.createConsentEvent).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subjectType: "CONTACT",
        document: "PRIVACY",
        action: "GRANTED",
        channel: "contact",
        idempotencyKey: "contact:msg-1",
        evidence: expect.objectContaining({ source: "contact_form", consent: true }),
      }),
    });

    expect(mocks.afterCallbacks).toHaveLength(1);
    await mocks.afterCallbacks[0]();
    expect(mocks.sendWithFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "msg",
        type: "contact",
        idempotencyKey: "contact:msg-1",
        eventType: "contact_message",
        aggregateId: "msg-1",
      })
    );
  });

  it("location 为纯空白时按未填写处理，不入库", async () => {
    const response = await POST(jsonRequest({ ...validPayload, location: "   " }));

    expect(response.status).toBe(200);
    expect(mocks.createMessage).toHaveBeenCalledWith({
      data: expect.objectContaining({ location: null }),
    });
  });
});
