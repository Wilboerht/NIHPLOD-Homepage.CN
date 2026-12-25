import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  sendLoginCode: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@/lib/oauth-cors", () => ({ getOAuthCorsHeaders: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/oauth-user-auth", () => ({
  authenticateOAuthUserRequest: vi.fn().mockResolvedValue({
    ok: true,
    payload: { id: "user-1" },
    ip: "127.0.0.1",
  }),
}));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.findUnique },
    smsCode: {
      findFirst: mocks.findFirst,
      count: mocks.count,
      create: mocks.create,
      updateMany: mocks.updateMany,
      deleteMany: mocks.deleteMany,
    },
  },
}));
vi.mock("@/lib/sms", () => ({
  generateVerifyCode: vi.fn().mockReturnValue("123456"),
  hashVerifyCode: vi.fn().mockReturnValue("hashed-code"),
  sendLoginCode: mocks.sendLoginCode,
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { POST } from "@/app/api/oauth/account/deletion/send-code/route";

function request() {
  return new NextRequest("http://localhost/api/oauth/account/deletion/send-code", {
    method: "POST",
  });
}

describe("OAuth 注销验证码发送", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUnique.mockResolvedValue({ phone: "13800138000", status: "ACTIVE" });
    mocks.findFirst.mockResolvedValue(null);
    mocks.count.mockResolvedValue(0);
    mocks.create.mockResolvedValue({ id: "sms-new" });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.deleteMany.mockResolvedValue({ count: 1 });
  });

  it("服务商拒绝时仅删除本次记录并返回明确错误", async () => {
    mocks.sendLoginCode.mockResolvedValue({
      success: false,
      errorCode: "FailedOperation.PhoneNumberInBlacklist",
      error: "手机号在黑名单中",
      retryable: false,
    });

    const res = await POST(request());
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error.code).toBe("SMS_PHONE_BLOCKED");
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { id: "sms-new" } });
  });

  it("真实发送成功后保存服务商流水号", async () => {
    mocks.sendLoginCode.mockResolvedValue({
      success: true,
      provider: "tencent",
      messageId: "serial-1",
    });

    const res = await POST(request());

    expect(res.status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: "sms-new" },
      data: expect.objectContaining({
        provider: "tencent",
        providerMessageId: "serial-1",
        deliveryStatus: "SUBMITTED",
      }),
    });
  });
});
