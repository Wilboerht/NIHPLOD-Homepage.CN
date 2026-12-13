import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  recordSent: vi.fn().mockResolvedValue(undefined),
  buildMessage: vi.fn().mockReturnValue({
    title: "BA 证书待审核",
    lines: ["- 证书编号：BAVP-1", "- 提交来源：BA 工作台"],
  }),
  alertEnabled: vi.fn().mockReturnValue(true),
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
      certificateId: "cert-1",
      certNumber: "BAVP-1",
      companyName: "测试公司",
      shopName: "测试店铺",
      startDate: "2026-12-08",
      endDate: "2026-12-31",
      submittedBy: "张三",
      createdAt: new Date().toISOString(),
    })
  ),
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIP: () => "127.0.0.1",
}));
vi.mock("@/lib/ba-certificate-message", () => ({
  isBaCertificateAlertEnabled: mocks.alertEnabled,
  buildBaCertificatePendingReviewMessage: mocks.buildMessage,
}));
vi.mock("@/lib/wecom-delivery", () => ({
  enqueueWecomNotification: mocks.enqueue,
}));
vi.mock("@/lib/notification-audit", () => ({
  recordAlertSent: mocks.recordSent,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { warn: vi.fn(), error: vi.fn() },
}));

import { POST } from "../certificate-submitted/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordSent.mockResolvedValue(undefined);
  mocks.buildMessage.mockReturnValue({
    title: "BA 证书待审核",
    lines: ["- 证书编号：BAVP-1", "- 提交来源：BA 工作台"],
  });
  mocks.alertEnabled.mockReturnValue(true);
  delete process.env.WECOM_BOT_WEBHOOK;
  delete process.env.WECOM_OPS_WEBHOOK;
});

function request() {
  return new NextRequest("https://nihplod.cn/api/internal/ba/certificate-submitted", {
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

describe("BA certificate submission notification", () => {
  it("未配置通知渠道时返回 503", async () => {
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
      targets: ["main"],
      created: true,
      ids: ["outbox-1"],
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { queued: true, duplicated: false },
    });

    expect(mocks.buildMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        certNumber: "BAVP-1",
        submittedBy: "张三",
        source: "BA 工作台",
      })
    );
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "ops",
        eventKey: "ba.certificate.pending_review",
        idempotencyKey: "ba-certificate-pending-review:BAVP-1:cert-1",
        eventType: "ba_certificate",
        aggregateType: "ba_certificate",
        aggregateId: "cert-1",
      })
    );
    expect(mocks.recordSent).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "BA 证书待审核",
        eventKey: "ba.certificate.pending_review",
        delivery: "queued",
        ruleKey: "ba-certificate-pending-review:BAVP-1:cert-1",
      })
    );
  });

  it("同一证书重复回调只入队一次、不重复写历史", async () => {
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

  it("通知被路由静音时返回 suppressed", async () => {
    process.env.WECOM_BOT_WEBHOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test";
    mocks.enqueue.mockResolvedValue({
      targets: [],
      created: false,
      ids: [],
      suppressed: true,
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { queued: false, suppressed: true },
    });
    expect(mocks.recordSent).toHaveBeenCalledWith(
      expect.objectContaining({ delivery: "suppressed" })
    );
  });

  it("证书通知总开关关闭时返回 skipped", async () => {
    mocks.alertEnabled.mockReturnValue(false);

    const response = await POST(request());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { queued: false, skipped: true },
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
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
