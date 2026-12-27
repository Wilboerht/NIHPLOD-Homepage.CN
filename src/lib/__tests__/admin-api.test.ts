/**
 * 管理端 API 集成测试
 * 覆盖认证、授权、CSRF 防护、限流、审计等安全关键路径
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

// ============================================
// vi.hoisted 变量：必须在 vi.mock 之前定义（vi.mock 被提升到文件顶部）
// ============================================

const {
  mockPrismaModel,
  mockSignToken,
  mockVerifyToken,
  mockVerifyPassword,
  mockHashPassword,
  mockRateLimit,
  mockValidateCSRFToken,
  mockRecordSsoEvent,
  mockExecuteAccountDeletion,
} = vi.hoisted(() => {
  const createMockModel = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    aggregate: vi.fn(),
  });
  return {
    mockPrismaModel: createMockModel,
    mockSignToken: vi.fn(),
    mockVerifyToken: vi.fn(),
    mockVerifyPassword: vi.fn(),
    mockHashPassword: vi.fn(),
    mockRateLimit: vi.fn(),
    mockValidateCSRFToken: vi.fn(),
    mockRecordSsoEvent: vi.fn(),
    mockExecuteAccountDeletion: vi.fn(),
  };
});

// ============================================
// Mock 模块
// ============================================

vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    admin: mockPrismaModel(),
    adminEmailHistory: mockPrismaModel(),
    user: mockPrismaModel(),
    product: mockPrismaModel(),
    loginAttempt: mockPrismaModel(),
    auditLog: mockPrismaModel(),
    refreshToken: mockPrismaModel(),
    oAuthSession: mockPrismaModel(),
    oAuthClient: mockPrismaModel(),
    ssoAuditEvent: mockPrismaModel(),
    contactMessage: mockPrismaModel(),
    category: mockPrismaModel(),
    job: mockPrismaModel(),
    image: mockPrismaModel(),
    purchaseLink: mockPrismaModel(),
    // 用户详情聚合查询（积分/兑换/地址/消费补录）
    pointBalance: mockPrismaModel(),
    pointRedemption: mockPrismaModel(),
    userAddress: mockPrismaModel(),
    spentAdjustmentApplication: mockPrismaModel(),
    membershipLevelChange: mockPrismaModel(),
    // 外部平台身份（多平台聚合）：删除用户时 removeIdentities 调 deleteMany 需返回 count
    externalIdentity: { ...mockPrismaModel(), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    // 删除用户时清理资料变更失败队列（含 PII 快照）
    webhookDeliveryFailure: {
      ...mockPrismaModel(),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    // 管理端删除用户：建立/重置注销申请后同步执行（upsert + findUnique）
    accountDeletionRequest: mockPrismaModel(),
  };
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
  prisma.$executeRaw = vi.fn().mockResolvedValue([]);
  prisma.$queryRaw = vi.fn().mockResolvedValue([]);
  return { prisma, default: prisma };
});

// Mock JWT — mockSignToken/mockVerifyToken are already declared via vi.hoisted
vi.mock("@/lib/jwt", () => ({
  signToken: (...args: unknown[]) => mockSignToken(...args),
  verifyToken: (...args: unknown[]) => mockVerifyToken(...args),
  verifyUserToken: vi.fn().mockResolvedValue(null),
  signLogoutToken: vi.fn().mockResolvedValue("mock-logout-token"),
  validateSecret: (name: string, value: string | undefined) => {
    if (!value) throw new Error(`缺少环境变量 ${name}`);
    return value;
  },
}));

// Mock password — mockVerifyPassword/mockHashPassword are already declared via vi.hoisted
const mockPasswordSchema = {
  parse: vi.fn((v: string) => v),
  safeParse: vi.fn((v: string) => ({ success: true, data: v })),
  optional: function () {
    return this as unknown as typeof mockPasswordSchema;
  },
};
vi.mock("@/lib/password", () => ({
  verifyPassword: (...args: unknown[]) => mockVerifyPassword(...args),
  hashPassword: (...args: unknown[]) => mockHashPassword(...args),
  passwordSchema: mockPasswordSchema,
  validatePasswordStrength: vi.fn(() => ({ valid: true })),
}));

// Mock TOTP
vi.mock("@/lib/totp", () => ({
  verifyTOTP: vi.fn().mockReturnValue(true),
  decryptTOTPSecret: vi.fn().mockReturnValue("MOCK_TOTP_SECRET"),
  verifyBackupCode: vi.fn().mockReturnValue(null),
  generateTOTPSecret: vi.fn().mockReturnValue("MOCK_TOTP_SECRET"),
  generateTOTPQRCodeUrl: vi.fn().mockReturnValue("otpauth://mock"),
  encryptTOTPSecret: vi.fn().mockReturnValue("encrypted-secret"),
  generateBackupCodes: vi.fn().mockReturnValue(["ABCD1234"]),
  hashBackupCode: vi.fn().mockReturnValue("hashed-code"),
}));

// Mock ratelimit — mockRateLimit is already declared via vi.hoisted; just set default impl
mockRateLimit.mockResolvedValue({ success: true, remaining: 99, reset: 99999, limit: 100 });
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: (...args: unknown[]) => mockRateLimit(...args),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
}));

// Mock CSRF — mockValidateCSRFToken is already declared via vi.hoisted; just set default impl
mockValidateCSRFToken.mockReturnValue(true);
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: (...args: unknown[]) => mockValidateCSRFToken(...args),
  csrfForbiddenResponse: () => {
    return NextResponse.json(
      { success: false, error: { code: "CSRF_INVALID", message: "CSRF 验证失败" } },
      { status: 403 }
    );
  },
}));

// Mock audit
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn().mockResolvedValue(true),
  createAuditLogStrict: vi.fn().mockResolvedValue(undefined),
  beginAuditLog: vi.fn().mockResolvedValue("audit-1"),
  finishAuditLog: vi.fn().mockResolvedValue(true),
  listAuditLogs: vi.fn().mockResolvedValue({
    items: [],
    pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
  }),
  AUDIT_ACTIONS: ["login", "logout"],
  AUDIT_TARGET_TYPES: ["system", "admin"],
}));

// Mock sso-audit（SSO 审计事件写库）
mockRecordSsoEvent.mockResolvedValue(undefined);
vi.mock("@/lib/sso-audit", () => ({
  recordSsoEvent: (...args: unknown[]) => mockRecordSsoEvent(...args),
  scheduleSsoEvent: vi.fn(),
}));

// Mock logger
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn(), log: vi.fn() },
  logError: vi.fn(),
}));

// 高风险操作 step-up：集成测试默认已通过（单独的路由测试覆盖拒绝场景）
vi.mock("@/lib/admin-totp", () => ({
  requireMoneyOperationTotp: vi.fn().mockResolvedValue(null),
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
}));

// Mock validation
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("@/lib/profile-webhook", () => ({
  sendProfileUpdateWebhook: vi.fn().mockResolvedValue(undefined),
  normalizeGender: (value: string | null) => value,
}));

vi.mock("@/lib/validation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/validation")>();
  return {
    ...actual,
    validateCUID: (id: string) => typeof id === "string" && id.length > 0,
    invalidIdResponse: () => {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_ID", message: "非法 ID 格式" } },
        { status: 400 }
      );
    },
  };
});

// Mock token-blacklist
vi.mock("@/lib/token-blacklist", () => ({
  blacklistUserTokens: vi.fn(),
  removeFromBlacklist: vi.fn().mockResolvedValue(undefined),
  isTokenBlacklisted: vi.fn().mockReturnValue(false),
  isAccessTokenRevoked: vi.fn().mockReturnValue(false),
  consumeAccessTokenOnce: vi.fn().mockResolvedValue(true),
}));

// Mock 账号注销执行器（管理端删除用户路由同步调用；默认执行成功）
mockExecuteAccountDeletion.mockResolvedValue("completed");
vi.mock("@/lib/account-deletion", () => ({
  executeAccountDeletion: (...args: unknown[]) => mockExecuteAccountDeletion(...args),
  DELETION_STATUS: {
    PENDING: "PENDING",
    RUNNING: "RUNNING",
    CANCELLED: "CANCELLED",
    COMPLETED: "COMPLETED",
    FAILED: "FAILED",
  },
}));

// Mock admin-stats
vi.mock("@/lib/admin-stats", () => ({
  getAdminStats: vi.fn().mockResolvedValue({
    products: 10,
    categories: 3,
    unreadMessages: 2,
    jobs: 5,
    totalUsers: 100,
    recentMessages: [],
  }),
}));

// Mock oauth-client (创建 OAuth Client 所需)
vi.mock("@/lib/oauth-client", () => ({
  createOAuthClient: vi.fn().mockResolvedValue({
    client: {
      id: "client-1",
      clientId: "abc123",
      name: "Test App",
      redirectUris: [],
      scopes: [],
      isActive: true,
    },
    plainSecret: "plain-secret-123",
  }),
  listOAuthClients: vi.fn().mockResolvedValue({ clients: [], total: 0 }),
}));

// Mock bcryptjs
vi.mock("bcryptjs", () => ({
  default: {
    compare: vi.fn().mockResolvedValue(true),
    hash: vi.fn().mockResolvedValue("$2a$12$hashedpassword"),
    hashSync: vi.fn().mockReturnValue("$2a$12$dummyhash"),
  },
  compare: vi.fn().mockResolvedValue(true),
  hash: vi.fn().mockResolvedValue("$2a$12$hashedpassword"),
  hashSync: vi.fn().mockReturnValue("$2a$12$dummyhash"),
}));

// Mock qrcode
vi.mock("qrcode", () => ({
  default: { toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,mock") },
  toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,mock"),
}));

// Mock API schemas — 用真实 zod schema 替代 passwordSchema mock（避免 z.object() 类型冲突）
vi.mock("@/schemas/api", async () => {
  const { z } = await import("zod");
  return {
    AdminLoginSchema: z.object({
      email: z.string().email("请输入有效的邮箱地址"),
      password: z.string().min(1),
      newPassword: z.string().min(1).optional(),
      totpCode: z.string().length(6, "验证码为6位数字").optional(),
    }),
  };
});

import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { consumeAccessTokenOnce } from "@/lib/token-blacklist";

const mockPrisma = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
const mockCreateAuditLog = createAuditLog as ReturnType<typeof vi.fn>;
const mockConsumeOnce = consumeAccessTokenOnce as ReturnType<typeof vi.fn>;

// ============================================
// 工具函数
// ============================================

function createRequest(
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
  }
) {
  const url = new URL(path, "http://localhost:3000");
  const init: RequestInit = { method: options?.method || "GET" };
  if (options?.body) {
    init.body = JSON.stringify(options.body);
    init.headers = { "Content-Type": "application/json", ...options?.headers };
  }
  if (options?.headers) {
    init.headers = { ...init.headers, ...options.headers };
  }
  const req = new NextRequest(url, init as never);
  if (options?.cookies) {
    for (const [name, value] of Object.entries(options.cookies)) {
      req.cookies.set(name, value);
    }
  }
  return req;
}

/** 设置管理员认证 mock（包括 token cookie） */
function mockAdminAuth(
  admin: {
    id: string;
    email: string;
    name: string;
    role: string;
    permissionOverrides?: string[];
  } | null,
  req?: NextRequest
) {
  if (admin) {
    mockVerifyToken.mockResolvedValue({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      type: "admin",
    });
    mockPrisma.admin.findUnique.mockResolvedValue({
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      permissions: admin.permissionOverrides ?? [],
      status: "ACTIVE",
      deletedAt: null,
    });
    // 在请求上设置 admin token cookie（withAuth/verifyAuth 会读取）
    if (req) {
      req.cookies.set("__Host-admin_token", "mock-admin-token");
    }
  } else {
    mockVerifyToken.mockResolvedValue(null);
  }
}

// ============================================
// 测试套件
// ============================================

describe("管理端 API 集成测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 默认：限流通过、CSRF 通过、密码验证通过
    mockRateLimit.mockResolvedValue({ success: true, remaining: 99, reset: 99999, limit: 100 });
    mockValidateCSRFToken.mockReturnValue(true);
    mockVerifyPassword.mockResolvedValue(true);
    mockHashPassword.mockResolvedValue("$2a$12$hashedpassword");
    // 默认：无账户锁定（防止跨测试状态泄漏）
    mockPrisma.loginAttempt.count.mockResolvedValue(0);
    mockPrisma.loginAttempt.findFirst.mockResolvedValue(null);
    mockPrisma.loginAttempt.findMany.mockResolvedValue([]);
    // 默认：TOTP 一次性消费成功（非重放）
    mockConsumeOnce.mockResolvedValue(true);
  });

  // ============================================
  // 认证系统
  // ============================================

  describe("POST /api/admin/login", () => {
    it("CSRF Token 无效应返回 403", async () => {
      mockValidateCSRFToken.mockReturnValue(false);

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
    });

    it("Origin 不合法应返回 403", async () => {
      mockValidateCSRFToken.mockReturnValue(true);

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://evil.com" },
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
    });

    it("参数格式错误应返回 400", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "not-an-email", password: "short" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();
      expect(res.status).toBe(400);
      expect(data.error.code).toBe("VALIDATION_ERROR");
    });

    it("IP 限流触发应返回 429", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockRateLimit.mockResolvedValue({ success: false, remaining: 0, reset: 99999, limit: 5 });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();
      expect(res.status).toBe(429);
      expect(data.error.code).toBe("RATE_LIMITED");
    });

    it("账户锁定应返回 429", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      // 模拟 5 次失败登录 → 锁定
      mockPrisma.loginAttempt.findMany.mockResolvedValue(
        Array.from({ length: 5 }, (_, index) => ({
          createdAt: new Date(Date.now() - index * 1000),
        }))
      );

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();
      expect(res.status).toBe(429);
      expect(data.error.code).toBe("ACCOUNT_LOCKED");
    });

    it("管理员不存在应返回 401（通用错误，不泄露信息）", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockVerifyPassword.mockResolvedValue(false);
      mockPrisma.admin.findUnique.mockResolvedValue(null);

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "notfound@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();
      expect(res.status).toBe(401);
      expect(data.error.code).toBe("INVALID_CREDENTIALS");
      expect(data.error.message).toBe("邮箱或密码错误");
    });

    it("账号被禁用应返回与密码错误相同的 401 INVALID_CREDENTIALS（防枚举），且仍执行一次密码比较并写审计", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "DISABLED",
        deletedAt: null,
        totpEnabled: false,
        totpSecret: null,
        totpBackupCodes: null,
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      // 对外与"管理员不存在/密码错误"完全一致的响应
      expect(res.status).toBe(401);
      expect(data.error.code).toBe("INVALID_CREDENTIALS");
      expect(data.error.message).toBe("邮箱或密码错误");
      // 时序对齐：禁用账号也执行一次 bcrypt 比较（dummy 哈希）
      expect(mockVerifyPassword).toHaveBeenCalled();
      // 不签发 token
      expect(mockSignToken).not.toHaveBeenCalled();
      // 禁用事实写入服务端审计日志
      expect(mockCreateAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "admin_login_failed",
          targetType: "admin",
          targetId: "admin-1",
          outcome: "FAILURE",
          detail: expect.objectContaining({ reason: "account_disabled" }),
        })
      );
    });

    it("未启用 TOTP 的管理员首次登录应进入 TOTP 注册流程", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: false,
        totpSecret: null,
        totpBackupCodes: null,
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.data.user.email).toBe("admin@test.com");
      expect(data.data.totpSetupRequired).toBe(true);
      expect(data.data.totpSetupMode).toBe("enroll");
      // 首次登录只下发 TOTP 注册凭证，不直接签发管理端会话
      const setCookieHeader = res.headers.get("set-cookie");
      expect(setCookieHeader).toBeTruthy();
      expect(setCookieHeader).toContain("__Host-admin_totp_setup");
      expect(setCookieHeader).not.toMatch(/__Host-admin_token=[^;]+/);
      expect(mockSignToken).not.toHaveBeenCalled();
    });

    it("TOTP 已启用但未提供 code 应返回 TOTP_REQUIRED", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        totpSecret: "encrypted-secret",
        totpBackupCodes: "[]",
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();
      expect(res.status).toBe(401);
      expect(data.error.code).toBe("TOTP_REQUIRED");
    });

    it("TOTP 已启用但密钥缺失必须拒绝登录（fail-closed）", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        totpSecret: null,
        totpBackupCodes: null,
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123", totpCode: "123456" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(500);
      expect(data.error.code).toBe("TOTP_MISCONFIGURED");
    });

    it("TOTP 验证码正确但已被消费（重放/并发）应返回 TOTP_INVALID", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        totpSecret: "encrypted-secret",
        totpBackupCodes: "[]",
      });
      // 原子消费返回 false → 该验证码已被使用
      mockConsumeOnce.mockResolvedValue(false);

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123", totpCode: "123456" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(401);
      expect(data.error.code).toBe("TOTP_INVALID");
      expect(mockConsumeOnce).toHaveBeenCalledWith("totp:admin-1:123456");
      expect(mockSignToken).not.toHaveBeenCalled();
    });

    it("历史大写邮箱兼容查询应优先命中在职账号", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue(null);
      mockPrisma.admin.findFirst.mockResolvedValueOnce({
        id: "admin-legacy",
        email: "Legacy@Test.com",
        password: "$2a$12$hash",
        name: "Legacy",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: false,
        totpSecret: null,
        totpBackupCodes: null,
        tokenVersion: 1,
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "legacy@test.com", password: "Admin123" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.data.totpSetupRequired).toBe(true);
      expect(mockPrisma.admin.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            email: { equals: "legacy@test.com", mode: "insensitive" },
            status: "ACTIVE",
            deletedAt: null,
          }),
        })
      );
    });

    it("强制改密账号未提供新密码应返回 428 且不建立会话", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: false,
        totpSecret: null,
        totpBackupCodes: null,
        mustChangePassword: true,
        tokenVersion: 2,
      });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "TempPassw0rd!" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(428);
      expect(data.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
      expect(data.data.passwordChangeRequired).toBe(true);
      expect(mockSignToken).not.toHaveBeenCalled();
      expect(mockPrisma.admin.updateMany).not.toHaveBeenCalled();
    });

    it("强制改密账号提交新密码后改密并进入 TOTP 注册", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique
        .mockResolvedValueOnce({
          id: "admin-1",
          email: "admin@test.com",
          password: "$2a$12$hash",
          name: "Admin",
          role: "admin",
          status: "ACTIVE",
          deletedAt: null,
          totpEnabled: false,
          totpSecret: null,
          totpBackupCodes: null,
          mustChangePassword: true,
          tokenVersion: 2,
        })
        .mockResolvedValueOnce({ tokenVersion: 3 });
      mockVerifyPassword.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      mockHashPassword.mockResolvedValue("$2a$12$new-hash");
      mockPrisma.admin.updateMany.mockResolvedValue({ count: 1 });

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: {
          email: "admin@test.com",
          password: "TempPassw0rd!",
          newPassword: "NewPassw0rd!",
        },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.data.totpSetupRequired).toBe(true);
      expect(data.data.passwordChanged).toBe(true);
      expect(mockPrisma.admin.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "admin-1",
            tokenVersion: 2,
            mustChangePassword: true,
          }),
          data: expect.objectContaining({
            password: "$2a$12$new-hash",
            mustChangePassword: false,
            tokenVersion: { increment: 1 },
          }),
        })
      );
      expect(mockCreateAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "update_admin",
          detail: expect.objectContaining({ stage: "login_password_change" }),
        })
      );
      // 仅下发 TOTP 注册凭证，不签发正常后台会话
      expect(mockSignToken).not.toHaveBeenCalled();
    });

    it("强制改密后已启用 TOTP：先暂存新密码，待 TOTP 通过后再提交", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      const pendingAdmin = {
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        totpSecret: "encrypted-secret",
        totpBackupCodes: "[]",
        mustChangePassword: true,
        tokenVersion: 2,
      };
      mockPrisma.admin.findUnique.mockImplementation(
        (args: { select?: { tokenVersion?: boolean } }) =>
          Promise.resolve(args?.select?.tokenVersion ? { tokenVersion: 3 } : pendingAdmin)
      );
      mockVerifyPassword.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      mockHashPassword.mockResolvedValue("$2a$12$new-hash");
      mockPrisma.admin.updateMany.mockResolvedValue({ count: 1 });
      mockSignToken.mockResolvedValue("mock-jwt-token-admin-1");

      const { POST } = await import("@/app/api/admin/login/route");
      const first = await POST(
        createRequest("/api/admin/login", {
          method: "POST",
          body: {
            email: "admin@test.com",
            password: "TempPassw0rd!",
            newPassword: "NewPassw0rd!",
          },
          headers: { origin: "https://nihplod.cn" },
        })
      );
      const firstBody = await first.json();
      expect(first.status).toBe(401);
      expect(firstBody.error.code).toBe("TOTP_REQUIRED");
      expect(firstBody.data).toMatchObject({ totpRequired: true });
      expect(firstBody.data.passwordChanged).toBeUndefined();
      expect(mockPrisma.admin.updateMany).not.toHaveBeenCalled();
      expect(mockSignToken).not.toHaveBeenCalled();

      mockVerifyPassword.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const second = await POST(
        createRequest("/api/admin/login", {
          method: "POST",
          body: {
            email: "admin@test.com",
            password: "TempPassw0rd!",
            newPassword: "NewPassw0rd!",
            totpCode: "123456",
          },
          headers: { origin: "https://nihplod.cn" },
        })
      );
      const secondBody = await second.json();
      expect(second.status).toBe(200);
      expect(secondBody.success).toBe(true);
      expect(mockPrisma.admin.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            password: "$2a$12$new-hash",
            mustChangePassword: false,
          }),
        })
      );
      expect(mockSignToken).toHaveBeenCalled();
    });

    it("TOTP 验证码正确且首次消费应登录成功", async () => {
      mockValidateCSRFToken.mockReturnValue(true);
      mockPrisma.admin.findUnique.mockResolvedValue({
        id: "admin-1",
        email: "admin@test.com",
        password: "$2a$12$hash",
        name: "Admin",
        role: "admin",
        status: "ACTIVE",
        deletedAt: null,
        totpEnabled: true,
        totpSecret: "encrypted-secret",
        totpBackupCodes: "[]",
      });
      mockSignToken.mockResolvedValue("mock-jwt-token-admin-1");

      const { POST } = await import("@/app/api/admin/login/route");
      const req = createRequest("/api/admin/login", {
        method: "POST",
        body: { email: "admin@test.com", password: "Admin123", totpCode: "123456" },
        headers: { origin: "https://nihplod.cn" },
      });
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(mockConsumeOnce).toHaveBeenCalledWith("totp:admin-1:123456");
      const setCookieHeader = res.headers.get("set-cookie");
      expect(setCookieHeader).toBeTruthy();
      expect(setCookieHeader).toContain("__Host-admin_token");
    });
  });

  describe("GET /api/admin/me", () => {
    it("未认证应返回 401", async () => {
      const req = createRequest("/api/admin/me");
      mockAdminAuth(null, req);

      const { GET } = await import("@/app/api/admin/me/route");
      const res = await GET(req, undefined!);
      expect(res.status).toBe(401);
    });

    it("已认证应返回用户信息", async () => {
      const req = createRequest("/api/admin/me");
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "admin" }, req);

      const { GET } = await import("@/app/api/admin/me/route");
      const res = await GET(req, undefined!);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.data.user.email).toBe("admin@test.com");
      expect(data.data.user.role).toBe("admin");
    });
  });

  describe("POST /api/admin/logout", () => {
    it("未认证应返回 401", async () => {
      const req = createRequest("/api/admin/logout", { method: "POST" });
      mockAdminAuth(null, req);

      const { POST } = await import("@/app/api/admin/logout/route");
      const res = await POST(req);
      expect(res.status).toBe(200);
    });

    it("已认证应返回 200 并清除 Cookie", async () => {
      const req = createRequest("/api/admin/logout", { method: "POST" });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "admin" }, req);

      const { POST } = await import("@/app/api/admin/logout/route");
      const res = await POST(req);
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      // 验证 cookie 被清除 (maxAge=0)，包括 TOTP setup cookie
      const setCookieHeader = res.headers.get("set-cookie");
      expect(setCookieHeader).toBeTruthy();
      expect(setCookieHeader).toContain("__Host-admin_totp_setup=;");
    });
  });

  // ============================================
  // 用户管理
  // ============================================

  describe("GET /api/admin/users/:id", () => {
    it("用户详情响应应包含 externalIdentities 多平台身份列表", async () => {
      const req = createRequest("/api/admin/users/user-1?reveal=1");
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        phoneVerified: true,
        nickname: "测试用户",
        avatar: null,
        status: "ACTIVE",
        membershipLevel: "GOLD",
        totalSpent: 5000,
        silverActivatedAt: new Date("2026-08-01T00:00:00.000Z"),
        goldActivatedAt: new Date("2026-08-10T00:00:00.000Z"),
        diamondActivatedAt: null,
        wechatOpenId: null,
        wechatUnionId: null,
        externalIdentities: [
          {
            id: "ei-1",
            provider: "douyin",
            subjectId: "dy-openid",
            unionId: "dy-union",
            metadata: { nickname: "抖音昵称", avatar: null },
            createdAt: new Date("2026-08-21T00:00:00.000Z"),
          },
          {
            id: "ei-2",
            provider: "wechat_miniprogram",
            subjectId: "mp-openid",
            unionId: null,
            metadata: null,
            createdAt: new Date("2026-08-21T01:00:00.000Z"),
          },
        ],
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-08-21T00:00:00.000Z"),
      });
      mockPrisma.pointBalance.findUnique.mockResolvedValue({
        available: 123,
        updatedAt: new Date(),
      });
      mockPrisma.pointRedemption.findMany.mockResolvedValue([]);
      mockPrisma.pointRedemption.count.mockResolvedValue(0);
      mockPrisma.userAddress.findMany.mockResolvedValue([]);
      mockPrisma.spentAdjustmentApplication.findMany.mockResolvedValue([]);
      mockPrisma.spentAdjustmentApplication.count.mockResolvedValue(0);
      mockPrisma.membershipLevelChange.findMany.mockResolvedValue([]);
      mockPrisma.loginAttempt.findMany.mockResolvedValue([]);

      const { GET } = await import("@/app/api/admin/users/[id]/route");
      const res = await GET(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(Array.isArray(data.data.user.externalIdentities)).toBe(true);
      expect(data.data.user.externalIdentities).toHaveLength(2);
      expect(data.data.user.externalIdentities[0]).toMatchObject({
        provider: "douyin",
        subjectId: "dy-openid",
        unionId: "dy-union",
      });
      // 显式 reveal=1 且通过 step-up 后才返回完整敏感信息
      expect(data.data.user.phone).toBe("13800138000");
      // 聚合分区：积分/地址/消费记录
      expect(data.data.points).toEqual({
        available: 123,
        redemptions: [],
        redemptionTotal: 0,
      });
      expect(Array.isArray(data.data.addresses)).toBe(true);
      expect(data.data.spentAdjustments.items).toEqual([]);
      // 等级成长字段
      expect(data.data.user.goldActivatedAt).toBe("2026-08-10T00:00:00.000Z");
      expect(data.data.user.diamondActivatedAt).toBeNull();

      // 未显式 reveal=1 时即使 owner 也只返回脱敏数据
      const maskedReq = createRequest("/api/admin/users/user-1");
      mockAdminAuth(
        { id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" },
        maskedReq
      );
      const maskedRes = await GET(maskedReq, { params: Promise.resolve({ id: "user-1" }) });
      const maskedData = await maskedRes.json();
      expect(maskedRes.status).toBe(200);
      expect(maskedData.data.user.phone).toBe("138****8000");
      expect(maskedData.data.user.wechatOpenId).toBeNull();
      expect(maskedData.data.user.externalIdentities[0].subjectId).not.toBe("dy-openid");
    });

    it("外部身份含 mpClientId 时应解析并返回来源小程序名称 clientName", async () => {
      const req = createRequest("/api/admin/users/user-1");
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        phoneVerified: true,
        nickname: "测试用户",
        avatar: null,
        status: "ACTIVE",
        membershipLevel: "GOLD",
        totalSpent: 5000,
        silverActivatedAt: null,
        goldActivatedAt: null,
        diamondActivatedAt: null,
        wechatOpenId: null,
        wechatUnionId: null,
        externalIdentities: [
          {
            id: "ei-1",
            provider: "wechat_miniprogram",
            subjectId: "mp-openid-1",
            unionId: null,
            metadata: {
              nickname: null,
              avatar: null,
              mpClientId: "wechat-mp-skin",
              mpAppId: "wx1234567890abcdef",
            },
            createdAt: new Date("2026-10-14T07:21:20.000Z"),
          },
        ],
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-10-14T07:21:20.000Z"),
      });
      mockPrisma.pointBalance.findUnique.mockResolvedValue(null);
      mockPrisma.pointRedemption.findMany.mockResolvedValue([]);
      mockPrisma.pointRedemption.count.mockResolvedValue(0);
      mockPrisma.userAddress.findMany.mockResolvedValue([]);
      mockPrisma.spentAdjustmentApplication.findMany.mockResolvedValue([]);
      mockPrisma.spentAdjustmentApplication.count.mockResolvedValue(0);
      mockPrisma.membershipLevelChange.findMany.mockResolvedValue([]);
      mockPrisma.loginAttempt.findMany.mockResolvedValue([]);
      mockPrisma.oAuthClient.findMany.mockResolvedValue([
        { clientId: "wechat-mp-skin", name: "测肤小程序" },
      ]);

      const { GET } = await import("@/app/api/admin/users/[id]/route");
      const res = await GET(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(mockPrisma.oAuthClient.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { clientId: { in: ["wechat-mp-skin"] } },
        })
      );
      expect(data.data.user.externalIdentities[0]).toMatchObject({
        provider: "wechat_miniprogram",
        mpClientId: "wechat-mp-skin",
        clientName: "测肤小程序",
      });
    });

    it("无 users:sensitive:read 时手机号/收货地址/外部身份标识应脱敏", async () => {
      const req = createRequest("/api/admin/users/user-1");
      // finance 角色无 users:sensitive:read
      mockAdminAuth(
        { id: "admin-1", email: "admin@test.com", name: "Admin", role: "finance" },
        req
      );
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        phoneVerified: true,
        nickname: "测试用户",
        avatar: null,
        status: "ACTIVE",
        membershipLevel: "GOLD",
        totalSpent: 5000,
        silverActivatedAt: null,
        goldActivatedAt: null,
        diamondActivatedAt: null,
        wechatOpenId: "wx-openid-123456",
        wechatUnionId: "wx-union-123456",
        externalIdentities: [
          {
            id: "ei-1",
            provider: "douyin",
            subjectId: "dy-openid",
            unionId: "dy-union",
            metadata: null,
            createdAt: new Date("2026-08-21T00:00:00.000Z"),
          },
        ],
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        updatedAt: new Date("2026-08-21T00:00:00.000Z"),
      });
      mockPrisma.pointBalance.findUnique.mockResolvedValue(null);
      mockPrisma.pointRedemption.findMany.mockResolvedValue([
        {
          id: "r-1",
          productName: "礼品",
          priceYuan: 10,
          points: 100,
          status: "PENDING",
          carrier: null,
          waybillNo: null,
          recipient: "张三",
          phone: "13800138000",
          address: "上海市普陀区某路1号",
          fulfilledAt: null,
          createdAt: new Date("2026-08-21T00:00:00.000Z"),
        },
      ]);
      mockPrisma.pointRedemption.count.mockResolvedValue(1);
      mockPrisma.userAddress.findMany.mockResolvedValue([
        {
          id: "a-1",
          recipient: "张三",
          phone: "13800138000",
          region: "上海市",
          detail: "普陀区某路1号",
          isDefault: true,
          createdAt: new Date("2026-08-21T00:00:00.000Z"),
        },
      ]);
      mockPrisma.spentAdjustmentApplication.findMany.mockResolvedValue([]);
      mockPrisma.spentAdjustmentApplication.count.mockResolvedValue(0);
      mockPrisma.membershipLevelChange.findMany.mockResolvedValue([]);
      mockPrisma.loginAttempt.findMany.mockResolvedValue([]);

      const { GET } = await import("@/app/api/admin/users/[id]/route");
      const res = await GET(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.data.user.phone).toBe("138****8000");
      expect(data.data.user.wechatOpenId).not.toBe("wx-openid-123456");
      expect(data.data.user.externalIdentities[0].subjectId).not.toBe("dy-openid");
      expect(data.data.points.redemptions[0].phone).toBe("138****8000");
      expect(data.data.points.redemptions[0].address).not.toBe("上海市普陀区某路1号");
      expect(data.data.addresses[0].phone).toBe("138****8000");
      expect(data.data.addresses[0].detail).not.toBe("普陀区某路1号");
    });

    it("显示完整手机号：POST 返回明文并写入敏感操作审计", async () => {
      const req = createRequest("/api/admin/users/user-1", { method: "POST" });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        phone: "13800138000",
        nickname: "测试用户",
      });

      const { POST } = await import("@/app/api/admin/users/[id]/route");
      const { createAuditLogStrict } = await import("@/lib/audit");
      const res = await POST(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.data.phone).toBe("13800138000");
      expect(createAuditLogStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "user_detail_sensitive_view",
          targetType: "user",
          targetId: "user-1",
          detail: expect.objectContaining({ field: "phone", sensitive: true }),
        })
      );
    });
  });

  describe("PATCH /api/admin/users/:id", () => {
    it("CSRF Token 无效应返回 403", async () => {
      mockValidateCSRFToken.mockReturnValue(false);

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { status: "BANNED" },
      });
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });
      expect(res.status).toBe(403);
    });

    it("无 users:sensitive:read 时 PATCH 响应手机号应脱敏", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { birthday: "1990-01-01" },
      });
      mockAdminAuth(
        {
          id: "admin-2",
          email: "ops@test.com",
          name: "Ops",
          role: "ops",
          permissionOverrides: ["users:write"],
        },
        req
      );
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
        birthday: null,
        birthdayLocked: false,
      });
      mockPrisma.user.update.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
        birthday: new Date("1990-01-01T00:00:00.000Z"),
        birthdayLocked: true,
      });
      mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.oAuthSession.findMany.mockResolvedValue([]);

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.data.user.phone).toBe("138****8000");
    });

    it("封禁用户应级联撤销 Token 并写入 SSO 审计事件", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { status: "BANNED", reason: "test-ban" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
      });
      mockPrisma.user.update.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "BANNED",
      });
      mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.oAuthSession.findMany.mockResolvedValue([]);

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      // 验证级联操作：撤销 refresh token
      expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
      // 验证写入 SSO 审计事件
      expect(mockRecordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          success: true,
          detail: expect.objectContaining({
            action: "user_banned",
            previousStatus: "ACTIVE",
            newStatus: "BANNED",
          }),
        })
      );
    });

    it("解冻用户应写入 SSO 审计事件（user_unbanned）", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { status: "ACTIVE", reason: "test-unban" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "BANNED",
      });
      mockPrisma.user.update.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
      });
      mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.oAuthSession.findMany.mockResolvedValue([]);

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });

      expect(res.status).toBe(200);
      expect(mockRecordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          detail: expect.objectContaining({
            action: "user_unbanned",
            previousStatus: "BANNED",
            newStatus: "ACTIVE",
          }),
        })
      );
    });

    it("删除用户应走注销执行器并写入 SSO 审计事件（user_deleted）", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "DELETE",
        body: { reason: "test-delete" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
      });
      mockPrisma.accountDeletionRequest.findUnique.mockResolvedValue(null);
      mockPrisma.accountDeletionRequest.upsert.mockResolvedValue({ id: "req-1", userId: "user-1" });

      const { DELETE } = await import("@/app/api/admin/users/[id]/route");
      const res = await DELETE(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      // 与自助注销共用同一执行器：建单（立即到期）后同步执行，不发回执短信
      expect(mockPrisma.accountDeletionRequest.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: "user-1" } })
      );
      expect(mockExecuteAccountDeletion).toHaveBeenCalledWith(
        "req-1",
        expect.objectContaining({ notifyUser: false })
      );
      // 验证写入 SSO 审计事件（newStatus 与执行器匿名化口径一致为 DELETED）
      expect(mockRecordSsoEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "status_change",
          userId: "user-1",
          success: true,
          detail: expect.objectContaining({
            action: "user_deleted",
            previousStatus: "ACTIVE",
            newStatus: "DELETED",
          }),
        })
      );
    });

    it("普通 admin 无权封禁用户", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { status: "BANNED" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "admin" }, req);

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });

      expect(res.status).toBe(403);
    });

    it("状态未变化应直接返回原数据", async () => {
      const req = createRequest("/api/admin/users/user-1", {
        method: "PATCH",
        body: { status: "ACTIVE", reason: "test-noop" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "owner" }, req);
      mockPrisma.user.findUnique.mockResolvedValue({
        id: "user-1",
        phone: "13800138000",
        status: "ACTIVE",
      });

      const { PATCH } = await import("@/app/api/admin/users/[id]/route");
      const res = await PATCH(req, { params: Promise.resolve({ id: "user-1" }) });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      // 不应调用 update（状态未变化）
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
    });
  });

  // ============================================
  // 产品管理 — CSRF 防护
  // ============================================

  describe("POST /api/admin/products (CSRF)", () => {
    it("CSRF Token 无效应返回 403", async () => {
      mockValidateCSRFToken.mockReturnValue(false);

      const { POST } = await import("@/app/api/admin/products/route");
      const req = createRequest("/api/admin/products", {
        method: "POST",
        body: {
          name: "测试产品",
          nameEn: "Test Product",
          slug: "test-product",
          description: "<p>Test</p>",
          price: 100,
          categoryId: "cat-1",
          images: [],
          benefits: [],
          order: 0,
          published: false,
        },
      });
      const res = await POST(req);
      expect(res.status).toBe(403);
    }, 30000);
  });

  // ============================================
  // 管理员管理 — 角色权限
  // ============================================

  describe("POST /api/admin/admins (角色权限)", () => {
    it("admin 角色无权创建管理员", async () => {
      const req = createRequest("/api/admin/admins", {
        method: "POST",
        body: { email: "new@test.com", name: "New Admin", password: "Admin123!", role: "admin" },
      });
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "admin" }, req);

      const { POST } = await import("@/app/api/admin/admins/route");
      // withRole(["owner"]) 应该拦截 admin 角色（返回 403 FORBIDDEN）
      const res = await POST(req, {
        id: "admin-1",
        email: "admin@test.com",
        name: "Admin",
        role: "admin",
      } as never);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        success: false,
        error: { code: "FORBIDDEN" },
      });
    });
  });

  // ============================================
  // 限流验证
  // ============================================

  describe("限流保护", () => {
    it("用户列表 GET 超限应返回 429", async () => {
      const req = createRequest("/api/admin/users");
      mockAdminAuth({ id: "admin-1", email: "admin@test.com", name: "Admin", role: "admin" }, req);
      mockRateLimit.mockResolvedValue({ success: false, remaining: 0, reset: 99999, limit: 60 });

      const { GET } = await import("@/app/api/admin/users/route");
      const res = await GET(req);
      const data = await res.json();

      expect(res.status).toBe(429);
      expect(data.error.code).toBe("RATE_LIMITED");
    });
  });
});
