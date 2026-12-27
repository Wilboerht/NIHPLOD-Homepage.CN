import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  readBody: vi.fn(),
  report: vi.fn(),
  retest: vi.fn(),
  lifecycle: vi.fn(),
}));

vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: () => "127.0.0.1",
}));
vi.mock("@/lib/internal-api", () => ({
  verifyInternalApiSignature: () => ({ project: "advisor" }),
  canonicalizeQuery: () => "",
  isProjectAllowed: () => true,
  isTimestampValid: () => true,
  checkAndRecordNonce: vi.fn().mockResolvedValue(true),
  hashRequestBody: vi.fn().mockResolvedValue("body-hash"),
}));
vi.mock("@/lib/request-body", () => ({ readInternalApiBody: mocks.readBody }));
vi.mock("@/lib/skin-notify", () => ({
  notifySkinReportReady: mocks.report,
  notifySkinRetestReminderResult: mocks.retest,
  notifySkinLifecycleMessage: mocks.lifecycle,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

function request(reportUrl: string) {
  return new NextRequest("http://localhost/api/v1/internal/wechat/send-template", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-internal-api-key": "key",
      "x-internal-api-signature": "signature",
      "x-internal-api-timestamp": "1700000000",
      "x-internal-api-nonce": "nonce-1234567890",
    },
    body: JSON.stringify({
      userId: "user01",
      templateType: "report_ready",
      score: 82,
      primaryConcern: "色斑",
      reportUrl,
    }),
  });
}

describe("POST /api/v1/internal/wechat/send-template", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readBody.mockImplementation((request: NextRequest) => request.text());
    mocks.report.mockResolvedValue({
      success: true,
      accepted: true,
      sent: false,
      queued: 1,
      deliveryIds: ["outbox-1"],
    });
  });

  it("拒绝非 HTTP/HTTPS 的通知链接", async () => {
    const response = await POST(request("javascript:alert(1)"));

    expect(response.status).toBe(400);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("HTTPS 通知链接正常进入异步接收流程", async () => {
    const response = await POST(request("https://smart.example.com/report/1"));
    const body = await response.json();

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.data).toMatchObject({ accepted: true, queued: 1, sent: false });
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });
});
