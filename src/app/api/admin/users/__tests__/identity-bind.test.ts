import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  adminAccess: vi.fn(),
  audit: vi.fn(),
  notify: vi.fn(),
  oauthClientFindUnique: vi.fn(),
  executeRaw: vi.fn(),
  queryRaw: vi.fn(),
  identityFindUnique: vi.fn(),
  identityCreate: vi.fn(),
  userUpdate: vi.fn(),
  validateCUID: vi.fn(),
}));

vi.mock("@/lib/prisma", () => {
  const tx = {
    $executeRaw: mocks.executeRaw,
    $queryRaw: mocks.queryRaw,
    externalIdentity: {
      findUnique: mocks.identityFindUnique,
      create: mocks.identityCreate,
    },
    user: { update: mocks.userUpdate },
  };
  const prisma = {
    oAuthClient: { findUnique: mocks.oauthClientFindUnique },
    $transaction: vi.fn(async (callback: (client: unknown) => unknown) => callback(tx)),
  };
  return { prisma, default: prisma };
});

vi.mock("@/lib/admin-support", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin-support")>();
  return {
    ...actual,
    requireAdminSupportAccess: mocks.adminAccess,
  };
});

vi.mock("@/lib/audit", () => ({
  createAuditLogTx: mocks.audit,
}));

vi.mock("@/lib/security-notify", () => ({
  enqueueSecurityActionNotification: mocks.notify,
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

vi.mock("@/lib/validation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/validation")>();
  return {
    ...actual,
    validateCUID: mocks.validateCUID,
    invalidIdResponse: () =>
      NextResponse.json({ success: false, error: { code: "INVALID_ID" } }, { status: 400 }),
  };
});

import { POST } from "../[id]/identities/route";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/users/user-1/identities", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({ id: "user-1" }) };

describe("POST /api/admin/users/[id]/identities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.adminAccess.mockResolvedValue({ ok: true, admin: OWNER });
    mocks.validateCUID.mockReturnValue(true);
    mocks.oauthClientFindUnique.mockResolvedValue({ clientId: "wechat-mp-skin" });
    mocks.queryRaw.mockResolvedValue([
      {
        phone: "13800138000",
        status: "ACTIVE",
        wechatOpenId: null,
        wechatUnionId: null,
      },
    ]);
    mocks.identityFindUnique.mockResolvedValue(null);
    mocks.identityCreate.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: "ei-new", ...data })
    );
    mocks.userUpdate.mockResolvedValue({});
    mocks.audit.mockResolvedValue("audit-1");
    mocks.notify.mockResolvedValue(undefined);
  });

  it("小程序身份绑定不写 wechatOpenId，已有官网 OpenID 时不误报冲突", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        phone: "13800138000",
        status: "ACTIVE",
        wechatOpenId: "open-openid",
        wechatUnionId: null,
      },
    ]);

    const res = await POST(
      createRequest({
        provider: "wechat_miniprogram",
        subjectId: "mp-openid",
        unionId: "union-1",
        mpClientId: "wechat-mp-skin",
        reason: "工单 123",
      }),
      context
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(mocks.userUpdate).toHaveBeenCalledTimes(1);
    const updateData = mocks.userUpdate.mock.calls[0][0].data;
    expect(updateData).toEqual({ wechatUnionId: "union-1" });
    expect(updateData).not.toHaveProperty("wechatOpenId");
  });

  it("小程序身份缺少 clientId 返回 400", async () => {
    const res = await POST(
      createRequest({
        provider: "wechat_miniprogram",
        subjectId: "mp-openid",
        reason: "工单 123",
      }),
      context
    );
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error.code).toBe("INVALID_PARAMS");
  });

  it("小程序绑定旧列已有相同 UnionID 时不重复更新用户", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        phone: "13800138000",
        status: "ACTIVE",
        wechatOpenId: null,
        wechatUnionId: "union-1",
      },
    ]);

    const res = await POST(
      createRequest({
        provider: "wechat_miniprogram",
        subjectId: "mp-openid",
        unionId: "union-1",
        mpClientId: "wechat-mp-skin",
        reason: "工单 123",
      }),
      context
    );

    expect(res.status).toBe(200);
    expect(mocks.userUpdate).not.toHaveBeenCalled();
  });

  it("wechat_open 绑定仍写入 wechatOpenId，且旧值不同时报冲突", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        phone: "13800138000",
        status: "ACTIVE",
        wechatOpenId: "existing-openid",
        wechatUnionId: null,
      },
    ]);

    const res = await POST(
      createRequest({
        provider: "wechat_open",
        subjectId: "new-openid",
        reason: "工单 123",
      }),
      context
    );
    const data = await res.json();

    expect(res.status).toBe(409);
    expect(data.error.code).toBe("LEGACY_IDENTITY_CONFLICT");
    expect(mocks.identityCreate).not.toHaveBeenCalled();
  });

  it("wechat_open 绑定在旧列为空时写入 wechatOpenId 与 wechatUnionId", async () => {
    const res = await POST(
      createRequest({
        provider: "wechat_open",
        subjectId: "open-openid",
        unionId: "union-1",
        reason: "工单 123",
      }),
      context
    );

    expect(res.status).toBe(200);
    expect(mocks.userUpdate).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { wechatOpenId: "open-openid", wechatUnionId: "union-1" },
    });
  });

  it("抖音身份绑定不触碰微信旧列", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        phone: "13800138000",
        status: "ACTIVE",
        wechatOpenId: "open-openid",
        wechatUnionId: "wx-union",
      },
    ]);

    const res = await POST(
      createRequest({
        provider: "douyin",
        subjectId: "dy-openid",
        unionId: "dy-union",
        reason: "工单 123",
      }),
      context
    );

    expect(res.status).toBe(200);
    expect(mocks.userUpdate).not.toHaveBeenCalled();
    expect(mocks.identityCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ provider: "douyin", unionId: "dy-union" }),
      })
    );
  });
});
