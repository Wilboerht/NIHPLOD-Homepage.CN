import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  recordSent: vi.fn().mockResolvedValue(undefined),
  format: vi.fn().mockReturnValue("formatted complaint"),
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
  readInternalApiBody: vi.fn().mockResolvedValue(
    JSON.stringify({
      complaintId: "complaint-1",
      channel: "tmall",
      contactInfo: null,
      description: "test complaint",
      createdAt: new Date().toISOString(),
    })
  ),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: () => "127.0.0.1",
}));
vi.mock("@/lib/wecom", () => ({
  formatBaComplaintToWecom: mocks.format,
}));
vi.mock("@/lib/wecom-delivery", () => ({
  enqueueWecomNotification: mocks.enqueue,
}));
vi.mock("@/lib/notification-audit", () => ({
  recordAlertSent: mocks.recordSent,
}));
vi.mock("@/lib/site-url", () => ({
  SITE_URL: "https://nihplod.cn",
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "../complaint-submitted/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordSent.mockResolvedValue(undefined);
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
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("写入 Outbox 后返回 queued，并记录告警历史", async () => {
    process.env.WECOM_BOT_WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test";
    mocks.enqueue.mockResolvedValue({
      targets: ["main", "ops"],
      created: true,
      ids: ["outbox-1", "outbox-2"],
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { queued: true, duplicated: false },
    });

    expect(mocks.format).toHaveBeenCalledWith(
      expect.objectContaining({
        link: "https://nihplod.cn/admin/messages?source=ba&id=complaint-1",
      })
    );
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ops",
        eventKey: "ba.complaint",
        idempotencyKey: "ba-complaint:complaint-1",
        eventType: "ba_complaint",
        aggregateId: "complaint-1",
      })
    );
    expect(mocks.recordSent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "新打假举报",
        type: "ops",
        delivery: "queued",
        ruleKey: "ba-complaint:complaint-1",
      })
    );
  });

  it("同一 complaintId 重复回调只入队一次、不重复写历史", async () => {
    process.env.WECOM_BOT_WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test";
    mocks.enqueue.mockResolvedValue({
      targets: ["main"],
      created: false,
      ids: ["outbox-1"],
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { queued: true, duplicated: true },
    });
    expect(mocks.recordSent).not.toHaveBeenCalled();
  });

  it("入队失败返回 502", async () => {
    process.env.WECOM_BOT_WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test";
    mocks.enqueue.mockRejectedValue(new Error("db down"));

    const response = await POST(request());
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: "WECOM_FAILED" },
    });
  });
});
