/**
 * resolveWechatBinding 单元测试（provider 写入语义）
 * 覆盖：小程序 provider 不写 User.wechatOpenId 旧列；默认 provider 行为不变；
 * ExternalIdentity 按 provider 双写
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/prisma", () => {
  const txClient = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    externalIdentity: { upsert: vi.fn(), findUnique: vi.fn() },
  };
  return {
    prisma: {
      smsCode: { findFirst: vi.fn(), updateMany: vi.fn() },
      // 绑定冲突预检（step 0，事务外）使用的顶层句柄
      user: { findUnique: vi.fn(), findFirst: vi.fn() },
      externalIdentity: { findUnique: vi.fn() },
      // OAuth 签发路径的会话句柄
      oAuthSession: { findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
      // 会话淘汰时查询 client 的 backchannelLogoutUri
      oAuthClient: { findUnique: vi.fn().mockResolvedValue(null) },
      // 事务 mock：直接以 txClient 执行回调，并暴露给测试断言
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
      __tx: txClient,
    },
  };
});

vi.mock("@/lib/sms", () => ({
  verifySmsCodeWithLimit: vi.fn().mockReturnValue(true),
  recordSmsCodeFailure: vi.fn().mockResolvedValue(undefined),
  SMS_CODE_MAX_ATTEMPTS: 5,
}));

vi.mock("@/lib/password", () => ({
  hashPassword: vi.fn().mockResolvedValue("hashed-password"),
  generateSecurePassword: vi.fn().mockReturnValue("generated-password"),
}));

vi.mock("@/lib/auth", () => ({
  checkUserStatus: vi.fn().mockResolvedValue({ valid: true }),
}));

vi.mock("@/lib/auth-security", () => ({
  saveRefreshToken: vi.fn().mockResolvedValue(undefined),
  extractDeviceInfo: vi.fn().mockReturnValue({ deviceName: "test" }),
}));

vi.mock("@/lib/backchannel-logout", () => ({
  enqueueBackchannelLogoutNotifications: vi.fn().mockResolvedValue(0),
  scheduleBackchannelRedelivery: vi.fn(),
}));

vi.mock("@/lib/jwt", () => ({
  signUserToken: vi.fn().mockResolvedValue("access-token"),
  signRefreshToken: vi.fn().mockResolvedValue("refresh-token"),
  signOAuthAccessToken: vi.fn().mockResolvedValue("oauth-access-token"),
}));

vi.mock("@/lib/auth-logger", () => ({
  logAuthEvent: vi.fn(),
}));

vi.mock("@/lib/sso-audit", () => ({
  scheduleSsoEvent: vi.fn(),
  recordSsoEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/client-ip", () => ({
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

const mockAuditNicknameBlocked = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/nickname-audit", () => ({
  auditNicknameBlocked: (...args: unknown[]) => mockAuditNicknameBlocked(...args),
}));

import { prisma } from "@/lib/prisma";
import { verifySmsCodeWithLimit, recordSmsCodeFailure } from "@/lib/sms";
import { signUserToken, signRefreshToken, signOAuthAccessToken } from "@/lib/jwt";
import { saveRefreshToken } from "@/lib/auth-security";
import { logAuthEvent } from "@/lib/auth-logger";
import { apiConsole } from "@/lib/logger";
import {
  resolveWechatBinding,
  type WechatBindingInput,
  type WechatOAuthIssueOptions,
} from "@/lib/wechat-binding";

const mockVerifyCode = verifySmsCodeWithLimit as ReturnType<typeof vi.fn>;
const mockRecordSmsCodeFailure = recordSmsCodeFailure as ReturnType<typeof vi.fn>;
const mockSignUserToken = signUserToken as ReturnType<typeof vi.fn>;
const mockSignRefreshToken = signRefreshToken as ReturnType<typeof vi.fn>;
const mockSignOAuthAccessToken = signOAuthAccessToken as ReturnType<typeof vi.fn>;
const mockSaveRefreshToken = saveRefreshToken as ReturnType<typeof vi.fn>;
const mockLogAuthEvent = logAuthEvent as ReturnType<typeof vi.fn>;
const mockWarn = apiConsole.warn as ReturnType<typeof vi.fn>;

type TxClient = {
  $queryRaw: ReturnType<typeof vi.fn>;
  $executeRaw: ReturnType<typeof vi.fn>;
  user: {
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  externalIdentity: {
    upsert: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
  };
};

const mockPrisma = prisma as unknown as {
  smsCode: {
    findFirst: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  user: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
  };
  externalIdentity: {
    findUnique: ReturnType<typeof vi.fn>;
  };
  oAuthSession: {
    findMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  __tx: TxClient;
};

/** 绑定冲突预检（step 0）默认无冲突：手机号无归属、无旧微信账户、无身份行 */
function mockPrecheckNoConflict() {
  mockPrisma.user.findUnique.mockResolvedValue(null);
  mockPrisma.user.findFirst.mockResolvedValue(null);
  mockPrisma.externalIdentity.findUnique.mockResolvedValue(null);
}

const createdUser = {
  id: "user-1",
  phone: "13800138000",
  password: "hashed-password",
  nickname: "测试用户",
  avatar: null,
};

function buildInput(provider?: string, oauth?: WechatOAuthIssueOptions): WechatBindingInput {
  return {
    phone: "13800138000",
    code: "123456",
    allowAutoPassword: true,
    wechatInfo: {
      type: "wechat_bind",
      openid: "mini-openid",
      unionid: "union-1",
      mpClientId: "wechat-mp-skin",
    },
    // 路由层总是传 NextRequest；extractDeviceInfo 已 mock，此处无需真实实例
    request: {} as WechatBindingInput["request"],
    ...(provider ? { provider } : {}),
    ...(oauth ? { oauth } : {}),
  };
}

const OAUTH_OPTIONS: WechatOAuthIssueOptions = {
  clientId: "wechat-mp-skin",
  scope: "openid profile phone membership",
  accessTokenTtlSeconds: 28800,
};

describe("resolveWechatBinding provider 写入语义", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrecheckNoConflict();
    mockPrisma.smsCode.findFirst.mockResolvedValue({ id: "sms-1", codeHash: "hash" });
    mockPrisma.smsCode.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.user.findFirst.mockResolvedValue(null); // 无旧微信账户
    mockPrisma.__tx.user.findUnique.mockResolvedValue(null); // 无该手机号用户
    mockPrisma.__tx.user.create.mockResolvedValue(createdUser);
    mockPrisma.__tx.externalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue(null); // 身份行不存在（无冲突）
  });

  it("provider=wechat_miniprogram 时创建用户不应写入 wechatOpenId 旧列", async () => {
    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    const createData = mockPrisma.__tx.user.create.mock.calls[0][0].data;
    // 小程序 openid 不得写入旧列（create 场景为 null）
    expect(createData.wechatOpenId).toBeNull();
    // UnionID 跨平台语义一致，照常写入
    expect(createData.wechatUnionId).toBe("union-1");
    // ExternalIdentity 按小程序 clientId 命名空间双写
    expect(mockPrisma.__tx.externalIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider_identityNamespace_subjectId: {
            provider: "wechat_miniprogram",
            identityNamespace: "wechat-mp-skin",
            subjectId: "mini-openid",
          },
        },
      })
    );
  });

  it("事务锁必须走 $executeRaw（pg_advisory_xact_lock 返回 void，$queryRaw 在 adapter-pg 下会抛错）", async () => {
    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    expect(mockPrisma.__tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__tx.$queryRaw).not.toHaveBeenCalled();
    const lockSql = String(mockPrisma.__tx.$executeRaw.mock.calls[0][0]);
    expect(lockSql).toContain("pg_advisory_xact_lock");
  });

  it("默认 provider（wechat_open）行为不变：创建用户写入 wechatOpenId", async () => {
    const result = await resolveWechatBinding(buildInput());

    expect(result.success).toBe(true);
    const createData = mockPrisma.__tx.user.create.mock.calls[0][0].data;
    expect(createData.wechatOpenId).toBe("mini-openid");
    expect(mockPrisma.__tx.externalIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider_identityNamespace_subjectId: {
            provider: "wechat_open",
            identityNamespace: "",
            subjectId: "mini-openid",
          },
        },
      })
    );
  });

  it("第三方昵称命中违规词：回退默认昵称、不落库原始昵称并写审计", async () => {
    const input = buildInput();
    input.wechatInfo = { ...input.wechatInfo, nickname: "色情" };

    const result = await resolveWechatBinding(input);

    expect(result.success).toBe(true);
    const createData = mockPrisma.__tx.user.create.mock.calls[0][0].data;
    expect(createData.nickname).toBe("用户_8000");

    const upsertArg = mockPrisma.__tx.externalIdentity.upsert.mock.calls[0][0];
    expect(upsertArg.create.metadata.nickname).toBeNull();

    expect(mockAuditNicknameBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        source: "wechat_bind",
        reason: "banned",
        category: "porn",
      })
    );
  });

  it("wechatInfo.mpClientId 存在时写入 metadata（mpClientId + mpAppId），供管理端识别来源小程序", async () => {
    const raw = process.env.MINIPROGRAM_CLIENTS;
    process.env.MINIPROGRAM_CLIENTS = JSON.stringify([
      { clientId: "wechat-mp-skin", appId: "wx1234567890abcdef", appSecret: "s".repeat(32) },
    ]);
    try {
      const input = buildInput("wechat_miniprogram");
      const result = await resolveWechatBinding({
        ...input,
        wechatInfo: {
          type: "wechat_bind",
          openid: "mini-openid",
          unionid: "union-1",
          mpClientId: "wechat-mp-skin",
        },
      });

      expect(result.success).toBe(true);
      expect(mockPrisma.__tx.externalIdentity.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            metadata: {
              nickname: null,
              avatar: null,
              mpClientId: "wechat-mp-skin",
              mpAppId: "wx1234567890abcdef",
            },
          }),
        })
      );
    } finally {
      if (raw === undefined) delete process.env.MINIPROGRAM_CLIENTS;
      else process.env.MINIPROGRAM_CLIENTS = raw;
    }
  });

  it("provider=douyin 创建用户时不写 wechatOpenId/wechatUnionId 微信系旧列", async () => {
    const result = await resolveWechatBinding(buildInput("douyin"));

    expect(result.success).toBe(true);
    const createData = mockPrisma.__tx.user.create.mock.calls[0][0].data;
    // 抖音 openid/unionid 均不得写入微信系旧列
    expect(createData.wechatOpenId).toBeNull();
    expect(createData.wechatUnionId).toBeNull();
    // ExternalIdentity 按 douyin provider 双写（unionId 正常保存用于跨应用聚合）
    expect(mockPrisma.__tx.externalIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          provider_identityNamespace_subjectId: {
            provider: "douyin",
            identityNamespace: "",
            subjectId: "mini-openid",
          },
        },
        create: expect.objectContaining({ provider: "douyin", unionId: "union-1" }),
      })
    );
  });

  it("provider=douyin 更新已有用户时不覆盖微信系旧列", async () => {
    mockPrisma.__tx.user.findUnique.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "wx-union",
    });
    mockPrisma.__tx.user.update.mockResolvedValue(createdUser);

    const result = await resolveWechatBinding(buildInput("douyin"));

    expect(result.success).toBe(true);
    const updateData = mockPrisma.__tx.user.update.mock.calls[0][0].data;
    // update 载荷中不应出现任何微信系旧列字段（保持原值）
    expect("wechatOpenId" in updateData).toBe(false);
    expect("wechatUnionId" in updateData).toBe(false);
  });

  it("身份已归属真实账户时应拒绝改绑（WECHAT_ALREADY_BOUND）", async () => {
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue({ userId: "user-other" });
    mockPrisma.__tx.user.findUnique
      .mockResolvedValueOnce(null) // 按手机号查无用户
      .mockResolvedValueOnce({ id: "user-other", phone: "13900139000" }); // 原归属为真实账户

    const result = await resolveWechatBinding(buildInput("douyin"));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("WECHAT_ALREADY_BOUND");
    }
    expect(mockPrisma.__tx.externalIdentity.upsert).not.toHaveBeenCalled();
  });

  it("身份已归属占位账户时应允许抢占并改挂到目标用户", async () => {
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue({ userId: "user-placeholder" });
    mockPrisma.__tx.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "user-placeholder", phone: "wx_placeholder_abc" });

    const result = await resolveWechatBinding(buildInput("douyin"));

    expect(result.success).toBe(true);
    // 身份行随 upsert 改挂到新建用户
    expect(mockPrisma.__tx.externalIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ userId: "user-1" }),
        create: expect.objectContaining({ userId: "user-1", provider: "douyin" }),
      })
    );
  });

  it("provider=wechat_miniprogram 更新已有用户时不应覆盖 wechatOpenId", async () => {
    // 已有该手机号的真实用户（无旧微信账户冲突）
    mockPrisma.__tx.user.findUnique.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: null,
    });
    mockPrisma.__tx.user.update.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "union-1",
    });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    const updateData = mockPrisma.__tx.user.update.mock.calls[0][0].data;
    // update 载荷中不应出现 wechatOpenId（保持原值）
    expect("wechatOpenId" in updateData).toBe(false);
    expect(updateData.wechatUnionId).toBe("union-1");
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("已有不同 wechatUnionId 时保留旧值并记录冲突告警", async () => {
    mockPrisma.__tx.user.findUnique.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "union-existing",
    });
    mockPrisma.__tx.user.update.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "union-existing",
    });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    expect(mockPrisma.__tx.user.update.mock.calls[0][0].data.wechatUnionId).toBe("union-existing");
    expect(mockLogAuthEvent).toHaveBeenCalledWith(
      "wechat_bind",
      expect.objectContaining({ unionIdConflict: true, userId: "user-1" })
    );
    expect(mockWarn).toHaveBeenCalledWith(
      "[WechatBind] 微信 UnionID 与账户现有值不一致，保留原值",
      { userId: "user-1", provider: "wechat_miniprogram" }
    );
  });

  it("已有相同 wechatUnionId 时不记录冲突告警", async () => {
    mockPrisma.__tx.user.findUnique.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "union-1",
    });
    mockPrisma.__tx.user.update.mockResolvedValue({
      ...createdUser,
      wechatOpenId: "open-platform-openid",
      wechatUnionId: "union-1",
    });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    expect(mockWarn).not.toHaveBeenCalled();
    expect(mockLogAuthEvent).toHaveBeenCalledWith(
      "wechat_bind",
      expect.not.objectContaining({ unionIdConflict: true })
    );
  });
});

describe("resolveWechatBinding 短信验证码类型（register/bind 双通道）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrecheckNoConflict();
    mockVerifyCode.mockReturnValue(true);
    mockPrisma.smsCode.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.user.findFirst.mockResolvedValue(null);
    mockPrisma.__tx.user.findUnique.mockResolvedValue(null);
    mockPrisma.__tx.user.create.mockResolvedValue(createdUser);
    mockPrisma.__tx.externalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue(null);
  });

  it("bind 类型验证码（小程序关联官网账户）应通过校验完成绑定", async () => {
    mockPrisma.smsCode.findFirst.mockResolvedValue({ id: "sms-1", codeHash: "hash", type: "bind" });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    // 查询应同时覆盖 register 与 bind 两种类型
    expect(mockPrisma.smsCode.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ type: { in: ["register", "bind"] } }),
      })
    );
    // 哈希含 type，校验必须使用记录自身的 type=bind
    expect(mockVerifyCode).toHaveBeenCalledWith("13800138000", "123456", "bind", "sms-1");
    // 验证通过：验证码被原子核销，绑定完成
    expect(mockPrisma.smsCode.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "sms-1", used: false }) })
    );
  });

  it("register 类型验证码仍以 register 校验（原有通道行为不变）", async () => {
    mockPrisma.smsCode.findFirst.mockResolvedValue({
      id: "sms-2",
      codeHash: "hash",
      type: "register",
    });

    const result = await resolveWechatBinding(buildInput());

    expect(result.success).toBe(true);
    expect(mockVerifyCode).toHaveBeenCalledWith("13800138000", "123456", "register", "sms-2");
  });

  it("验证码错误应递增单码失败计数且返回 INVALID_CODE（不锁定手机号）", async () => {
    mockPrisma.smsCode.findFirst.mockResolvedValue({ id: "sms-3", codeHash: "hash", type: "bind" });
    mockVerifyCode.mockReturnValue(false);

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("INVALID_CODE");
    }
    // 单码防爆破：失败计数递增（达到上限由 sms 模块作废该码）
    expect(mockVerifyCode).toHaveBeenCalledWith("13800138000", "123456", "bind", "sms-3");
    // 核销不应发生
    expect(mockPrisma.smsCode.updateMany).not.toHaveBeenCalled();
  });
});

describe("resolveWechatBinding 安全回归（IP 绑定 / 冲突预检）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrecheckNoConflict();
    mockVerifyCode.mockReturnValue(true);
    mockPrisma.smsCode.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.user.findFirst.mockResolvedValue(null);
    mockPrisma.__tx.user.findUnique.mockResolvedValue(null);
    mockPrisma.__tx.user.create.mockResolvedValue(createdUser);
    mockPrisma.__tx.externalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("SMS_VERIFY_IP_BIND=true 且 IP 不匹配：拒绝核销且不烧码", async () => {
    vi.stubEnv("SMS_VERIFY_IP_BIND", "true");
    // 发码记录 IP 与请求 IP（getClientIP mock 固定 127.0.0.1）不一致
    mockPrisma.smsCode.findFirst.mockResolvedValue({
      id: "sms-9",
      codeHash: "hash",
      type: "bind",
      ipAddress: "10.0.0.9",
    });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("INVALID_CODE");
      expect(result.message).toBe("验证环境异常，请重新获取验证码");
    }
    // IP 校验在核销之前：不验码、不烧码、不递增失败计数
    expect(mockVerifyCode).not.toHaveBeenCalled();
    expect(mockPrisma.smsCode.updateMany).not.toHaveBeenCalled();
    expect(mockRecordSmsCodeFailure).not.toHaveBeenCalled();
  });

  it("SMS_VERIFY_IP_BIND=true 且 IP 一致：正常核销完成绑定", async () => {
    vi.stubEnv("SMS_VERIFY_IP_BIND", "true");
    mockPrisma.smsCode.findFirst.mockResolvedValue({
      id: "sms-10",
      codeHash: "hash",
      type: "bind",
      ipAddress: "127.0.0.1",
    });

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    expect(mockPrisma.smsCode.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "sms-10", used: false }) })
    );
  });

  it("微信身份已绑定其他真实账户：预检即返回 WECHAT_ALREADY_BOUND，不发生短信验证", async () => {
    // 身份行归属 user-other；目标手机号无归属；原归属账户为真实手机号账户
    mockPrisma.externalIdentity.findUnique.mockResolvedValue({ userId: "user-other" });
    mockPrisma.user.findUnique.mockImplementation(
      async (args: { where: Record<string, unknown> }) =>
        "phone" in args.where ? null : { phone: "13900139000" }
    );

    const result = await resolveWechatBinding(buildInput("douyin"));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("WECHAT_ALREADY_BOUND");
    }
    // 预检在短信验证之前：验证码查询/校验/核销均未发生
    expect(mockPrisma.smsCode.findFirst).not.toHaveBeenCalled();
    expect(mockVerifyCode).not.toHaveBeenCalled();
    expect(mockPrisma.smsCode.updateMany).not.toHaveBeenCalled();
  });

  it("微信旧列已绑定其他真实账户：预检即返回 WECHAT_ALREADY_BOUND，不发生短信验证", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ id: "user-old", phone: "13900139000" });

    const result = await resolveWechatBinding(buildInput());

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("WECHAT_ALREADY_BOUND");
    }
    expect(mockPrisma.smsCode.findFirst).not.toHaveBeenCalled();
  });
});

describe("resolveWechatBinding OAuth 签发路径", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrecheckNoConflict();
    mockVerifyCode.mockReturnValue(true);
    mockPrisma.smsCode.findFirst.mockResolvedValue({ id: "sms-1", codeHash: "hash", type: "bind" });
    mockPrisma.smsCode.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.user.findFirst.mockResolvedValue(null);
    mockPrisma.__tx.user.findUnique.mockResolvedValue(null);
    mockPrisma.__tx.user.create.mockResolvedValue(createdUser);
    mockPrisma.__tx.externalIdentity.upsert.mockResolvedValue({ id: "ei-1" });
    mockPrisma.__tx.externalIdentity.findUnique.mockResolvedValue(null);
    // 默认无活跃会话
    mockPrisma.oAuthSession.findMany.mockResolvedValue([]);
  });

  it("传入 oauth 参数时应创建 OAuthSession 并签发 RS256 OAuth token", async () => {
    const result = await resolveWechatBinding(buildInput("wechat_miniprogram", OAUTH_OPTIONS));

    expect(result.success).toBe(true);
    if (!result.success) return;

    // OAuthSession：关联 user+client，sessionId 随机，scopes 按空格拆分，expiresAt 30 天硬上限
    const sessionCreate = mockPrisma.oAuthSession.create.mock.calls[0][0];
    expect(sessionCreate.data.userId).toBe("user-1");
    expect(sessionCreate.data.clientId).toBe("wechat-mp-skin");
    expect(typeof sessionCreate.data.sessionId).toBe("string");
    expect(sessionCreate.data.scopes).toEqual(["openid", "profile", "phone", "membership"]);
    expect(sessionCreate.data.expiresAt).toBeInstanceOf(Date);
    const sessionId = sessionCreate.data.sessionId as string;

    // Access Token：OAuth 口径（RS256），expiresIn 取 client TTL，携带 sid
    expect(mockSignOAuthAccessToken).toHaveBeenCalledWith({
      id: "user-1",
      phone: "13800138000",
      clientId: "wechat-mp-skin",
      scope: "openid profile phone membership",
      expiresIn: "28800s",
      sid: sessionId,
      authTime: expect.any(Number),
    });
    // Refresh Token：携带 client_id/scope/sid
    expect(mockSignRefreshToken).toHaveBeenCalledWith({
      id: "user-1",
      clientId: "wechat-mp-skin",
      scope: "openid profile phone membership",
      sid: sessionId,
      authTime: expect.any(Number),
    });
    // 落库 refresh token 按 client 维度隔离（第 5 参为 clientId）
    expect(mockSaveRefreshToken).toHaveBeenCalledWith(
      "user-1",
      "refresh-token",
      expect.any(Date),
      expect.anything(),
      "wechat-mp-skin",
      sessionId
    );
    // 返回 OAuth token 与 expiresIn
    expect(result.data.accessToken).toBe("oauth-access-token");
    expect(result.data.refreshToken).toBe("refresh-token");
    expect(result.data.expiresIn).toBe(28800);
    // 不再走内部 HS256 签发
    expect(mockSignUserToken).not.toHaveBeenCalled();
  });

  it("同一 user+client 活跃会话达到上限时应撤销最旧会话", async () => {
    // 已有 10 个活跃会话（= 上限），应撤销最旧 1 个后再建新会话
    mockPrisma.oAuthSession.findMany.mockResolvedValue(
      Array.from({ length: 10 }, (_, i) => ({ id: `sess-${i}` }))
    );

    const result = await resolveWechatBinding(buildInput("wechat_miniprogram", OAUTH_OPTIONS));

    expect(result.success).toBe(true);
    expect(mockPrisma.oAuthSession.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["sess-0"] } },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mockPrisma.oAuthSession.create).toHaveBeenCalled();
  });

  it("不传 oauth 参数时保持内部 HS256 签发，不创建 OAuthSession", async () => {
    const result = await resolveWechatBinding(buildInput("wechat_miniprogram"));

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(mockSignUserToken).toHaveBeenCalledWith({ id: "user-1" });
    expect(result.data.accessToken).toBe("access-token");
    expect(result.data.expiresIn).toBeUndefined();
    expect(mockSignOAuthAccessToken).not.toHaveBeenCalled();
    expect(mockPrisma.oAuthSession.create).not.toHaveBeenCalled();
  });
});
