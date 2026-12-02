import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
}));

vi.mock("@/lib/internal-api", () => ({
  canonicalizeQuery: () => "",
  checkAndRecordNonce: vi.fn().mockResolvedValue(true),
  hashRequestBody: vi.fn().mockResolvedValue("body-hash"),
  isProjectAllowed: () => true,
  isTimestampValid: () => true,
  verifyInternalApiSignature: () => ({ project: "ba" }),
}));
vi.mock("@/lib/request-body", () => ({
  readInternalApiBody: vi.fn().mockResolvedValue(JSON.stringify({
    complaintId: "complaint-1",
    channel: "tmall",
    contactInfo: null,
    description: "test complaint",
    createdAt: new Date().toISOString(),
  })),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: () => "127.0.0.1",
}));
vi.mock("@/lib/wecom", () => ({
  formatBaComplaintToWecom: vi.fn().mockReturnValue("formatted complaint"),
  sendWecomNotification: mocks.send,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "../complaint-submitted/route";

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.WECOM_BOT_WEBHOOK;
  delete process.env.WECOM_OPS_WEBHOOK;
});

function request() {
  return new NextRequest("https://nihplod.cn/api/internal/ba/complaint-submitted", {
    method: "POST",
    headers: {
      "x-internal-api-key": "test-key",
      "x-internal-api-signature": "test-signature",
      "x-internal-api-timestamp": "1700000000",
      "x-internal-api-nonce": "test-nonce",
      "content-type": "application/json",
    },
    body: "{}",
  });
}

describe("BA complaint notification", () => {
  it("未配置通知渠道时返回 503，不伪装为 skipped 成功", async () => {
    const response = await POST(request());
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "NOTIFICATION_NOT_CONFIGURED" },
    });
  });

  it("实际发送成功时才返回 sent=true", async () => {
    process.env.WECOM_OPS_WEBHOOK = "https://example.invalid/webhook";
    mocks.send.mockResolvedValue({ success: true });
    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { sent: true },
    });
  });
});
