import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockTencentPullStatus } = vi.hoisted(() => ({ mockTencentPullStatus: vi.fn() }));

vi.mock("tencentcloud-sdk-nodejs/tencentcloud/services/sms/v20210111/index.js", () => ({
  v20210111: {
    Client: class {
      PullSmsSendStatusByPhoneNumber = mockTencentPullStatus;
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { smsCode: { findMany: vi.fn(), updateMany: vi.fn() } },
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import {
  getSmsFailureDetails,
  reconcileSmsDeliveryStatus,
  recordSmsCodeAccepted,
} from "@/lib/sms-delivery";

const mockFindMany = prisma.smsCode.findMany as ReturnType<typeof vi.fn>;
const mockUpdateMany = prisma.smsCode.updateMany as ReturnType<typeof vi.fn>;
const mockFetch = vi.fn();

function candidate(provider: "aliyun" | "tencent") {
  return {
    id: "sms-1",
    phone: "13800138000",
    provider,
    providerMessageId: provider === "tencent" ? "serial-1" : "biz-1",
    sentAt: new Date(Date.now() - 120_000),
  };
}

describe("短信服务商错误分类", () => {
  it.each([
    ["LimitExceeded.PhoneNumberDailyLimit", 429, "SMS_PROVIDER_RATE_LIMITED"],
    ["FailedOperation.PhoneNumberInBlacklist", 403, "SMS_PHONE_BLOCKED"],
    ["InvalidParameterValue.IncorrectPhoneNumber", 400, "SMS_PHONE_UNAVAILABLE"],
    ["FailedOperation.TemplateIncorrectOrUnapproved", 503, "SMS_UNAVAILABLE"],
    ["InternalError.Timeout", 503, "SMS_FAILED"],
  ])("%s 映射为 %i / %s", (errorCode, status, code) => {
    expect(getSmsFailureDetails({ errorCode, retryable: true })).toEqual({
      status,
      code,
      message: expect.any(String),
    });
  });
});

describe("短信投递追踪", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TENCENT_SMS_SECRET_ID", "test-secret-id");
    vi.stubEnv("TENCENT_SMS_SECRET_KEY", "test-secret-key");
    vi.stubEnv("TENCENT_SMS_APP_ID", "test-app-id");
    vi.stubEnv("SMS_ACCESS_KEY_ID", "test-access-key");
    vi.stubEnv("SMS_ACCESS_KEY_SECRET", "test-access-secret");
    vi.stubEnv("SMS_COUNTRY_CODE", "+86");
    vi.stubGlobal("fetch", mockFetch);
    mockUpdateMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("真实发送受理后保存服务商流水号并标记待回执", async () => {
    await recordSmsCodeAccepted("sms-1", {
      success: true,
      provider: "tencent",
      messageId: "serial-1",
    });

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sms-1" },
      data: expect.objectContaining({
        provider: "tencent",
        providerMessageId: "serial-1",
        deliveryStatus: "SUBMITTED",
      }),
    });
  });

  it("腾讯云 SUCCESS 回执更新为 DELIVERED", async () => {
    const item = candidate("tencent");
    mockFindMany.mockResolvedValue([item]);
    mockTencentPullStatus.mockResolvedValue({
      PullSmsSendStatusSet: [
        {
          SerialNo: "serial-1",
          ReportStatus: "SUCCESS",
          UserReceiveTime: Math.floor(Date.now() / 1000),
        },
      ],
    });

    const stats = await reconcileSmsDeliveryStatus({ limit: 1 });

    expect(stats).toMatchObject({ checked: 1, delivered: 1, failed: 0, errors: 0 });
    expect(mockTencentPullStatus).toHaveBeenCalledWith(
      expect.objectContaining({ PhoneNumber: "+8613800138000" })
    );
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sms-1", deliveryStatus: "SUBMITTED" },
      data: expect.objectContaining({ deliveryStatus: "DELIVERED" }),
    });
  });

  it("腾讯云 FAIL 回执保存失败原因", async () => {
    mockFindMany.mockResolvedValue([candidate("tencent")]);
    mockTencentPullStatus.mockResolvedValue({
      PullSmsSendStatusSet: [
        { SerialNo: "serial-1", ReportStatus: "FAIL", Description: "手机号停机" },
      ],
    });

    const stats = await reconcileSmsDeliveryStatus({ limit: 1 });

    expect(stats).toMatchObject({ checked: 1, delivered: 0, failed: 1 });
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sms-1", deliveryStatus: "SUBMITTED" },
      data: expect.objectContaining({ deliveryStatus: "FAILED", deliveryError: "手机号停机" }),
    });
  });

  it("阿里云按 BizId 查询并将 SendStatus=3 更新为已送达", async () => {
    mockFindMany.mockResolvedValue([candidate("aliyun")]);
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          Code: "OK",
          SmsSendDetailDTOs: {
            SmsSendDetailDTO: [
              { SendStatus: 3, ErrCode: "DELIVERED", ReceiveDate: "2026-12-25 19:30:00" },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const stats = await reconcileSmsDeliveryStatus({ limit: 1 });

    expect(stats).toMatchObject({ checked: 1, delivered: 1, failed: 0, errors: 0 });
    const [, request] = mockFetch.mock.calls[0];
    expect(String(request.body)).toContain("Action=QuerySendDetails");
    expect(String(request.body)).toContain("BizId=biz-1");
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sms-1", deliveryStatus: "SUBMITTED" },
      data: expect.objectContaining({ deliveryStatus: "DELIVERED" }),
    });
  });

  it("超过 24 小时无回执标记 UNKNOWN，不重复查询服务商", async () => {
    mockFindMany.mockResolvedValue([
      { ...candidate("tencent"), sentAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    ]);

    const stats = await reconcileSmsDeliveryStatus({ limit: 1 });

    expect(stats).toMatchObject({ checked: 1, unknown: 1, errors: 0 });
    expect(mockTencentPullStatus).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "sms-1", deliveryStatus: "SUBMITTED" },
      data: expect.objectContaining({ deliveryStatus: "UNKNOWN" }),
    });
  });
});
