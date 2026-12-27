import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequest, mockNotifyEvent, mockNotifyCooldown, mockAdminFindFirst } = vi.hoisted(() => ({
  mockRequest: vi.fn(),
  mockNotifyEvent: vi.fn(),
  mockNotifyCooldown: vi.fn(),
  mockAdminFindFirst: vi.fn(),
}));

vi.mock("@/lib/ba-certificate-proxy", () => ({
  baCertificateRequest: (...args: unknown[]) => mockRequest(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { admin: { findFirst: mockAdminFindFirst } },
}));
vi.mock("@/lib/alert-notify", () => ({
  notifyOperationalEvent: mockNotifyEvent,
  notifyWithCooldown: mockNotifyCooldown,
}));
vi.mock("@/lib/site-url", () => ({ SITE_URL: "https://nihplod.cn" }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import {
  notifyBaCertificateIssued,
  notifyBaCertificatePendingReview,
  scanBaCertificateAlerts,
} from "@/lib/ba-certificate-notify";
import type { BaCertificateListItem } from "@/lib/ba-certificates";

const NOW = new Date("2026-12-08T02:00:00Z"); // UTC+8 10:00

function cert(overrides: Partial<BaCertificateListItem> = {}): BaCertificateListItem {
  return {
    id: "cert-1",
    certNumber: "BAVP-1",
    status: "ISSUED",
    displayStatus: "ISSUED",
    companyName: "测试公司",
    shopName: "测试店铺",
    scopeText: "",
    authorizer: "",
    phoneMasked: null,
    startDate: "2026-01-01",
    endDate: "2026-12-31",
    auditorName: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    artifact: { pngReady: true, pdfReady: true },
    allowedActions: {},
    ...overrides,
  };
}

function list(items: BaCertificateListItem[]) {
  return {
    ok: true as const,
    status: 200,
    data: { items, total: items.length, page: 1, pageSize: 100 },
  };
}

describe("notifyBaCertificateIssued", () => {
  beforeEach(() => vi.clearAllMocks());

  it("核发成功后发送含证书信息与管理端链接的 ops 通知", () => {
    notifyBaCertificateIssued(
      {
        certNumber: "BAVP-1",
        companyName: "测试公司",
        shopName: "测试店铺",
        startDate: "2026-12-08",
        endDate: "2026-12-31",
        displayStatus: "ISSUED",
      },
      "key-1"
    );

    expect(mockNotifyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "ba-certificate-issued:BAVP-1:key-1",
        type: "ops",
        title: "BA 证书已核发",
        lines: expect.arrayContaining([
          "- 证书编号：BAVP-1",
          "- 企业/店铺：测试公司 / 测试店铺",
          "- 有效期：2026-12-08 ~ 2026-12-31",
          "- 当前状态：已签发",
          "- 管理端：https://nihplod.cn/admin/subsites/ba/certificates?q=BAVP-1",
        ]),
      })
    );
  });

  it("证书动态字段会中和 Markdown 链接与格式注入", () => {
    notifyBaCertificateIssued(
      {
        certNumber: "BAVP-1",
        companyName: "[点击](https://evil.example)",
        shopName: "**店铺**",
      },
      "key-1"
    );

    const lines = mockNotifyEvent.mock.calls[0][0].lines.join("\n") as string;
    expect(lines).toContain("\\[点击\\]\\(https://evil.example\\)");
    expect(lines).not.toContain("[点击](https://evil.example)");
  });

  it("缺少证书编号时不发送", () => {
    notifyBaCertificateIssued({ companyName: "测试公司" }, "key-1");
    expect(mockNotifyEvent).not.toHaveBeenCalled();
  });
});

describe("notifyBaCertificatePendingReview", () => {
  beforeEach(() => vi.clearAllMocks());

  it("提报成功后发送含提交人与管理端链接的待审核通知", () => {
    notifyBaCertificatePendingReview(
      {
        certNumber: "BAVP-1",
        companyName: "测试公司",
        shopName: "测试店铺",
        startDate: "2026-12-08",
        endDate: "2026-12-31",
        displayStatus: "PENDING",
      },
      "key-1",
      "张三"
    );

    expect(mockNotifyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "ba.certificate.pending_review",
        idempotencyKey: "ba-certificate-pending-review:BAVP-1:key-1",
        type: "ops",
        title: "BA 证书待审核",
        lines: expect.arrayContaining([
          "- 证书编号：BAVP-1",
          "- 企业/店铺：测试公司 / 测试店铺",
          "- 有效期：2026-12-08 ~ 2026-12-31",
          "- 提交人：张三",
          "- 当前状态：待审核",
          "- 管理端：https://nihplod.cn/admin/subsites/ba/certificates?q=BAVP-1",
        ]),
      })
    );
  });

  it("缺少证书编号时不发送", () => {
    notifyBaCertificatePendingReview({ companyName: "测试公司" }, "key-1");
    expect(mockNotifyEvent).not.toHaveBeenCalled();
  });
});

describe("scanBaCertificateAlerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminFindFirst.mockResolvedValue({
      id: "owner-1",
      email: "owner@test.com",
      name: "Owner",
      role: "owner",
      permissions: [],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("发送当日生效与到期/过期汇总", async () => {
    mockRequest.mockResolvedValue(
      list([
        cert({
          id: "activated",
          certNumber: "BAVP-ACT",
          startDate: "2026-12-08",
          endDate: "2027-12-31",
          createdAt: "2026-12-01T00:00:00.000Z",
        }),
        cert({
          id: "issued-today",
          certNumber: "BAVP-TODAY",
          startDate: "2026-12-08",
          endDate: "2027-12-31",
          createdAt: "2026-12-08T01:00:00.000Z",
        }),
        cert({ id: "exp30", certNumber: "BAVP-30", endDate: "2026-12-31" }),
        cert({ id: "exp7", certNumber: "BAVP-7", endDate: "2026-12-15" }),
        cert({ id: "exp1", certNumber: "BAVP-1", endDate: "2026-12-09" }),
        cert({
          id: "expired",
          certNumber: "BAVP-EXP",
          displayStatus: "EXPIRED",
          endDate: "2026-12-01",
        }),
        cert({
          id: "old-expired",
          certNumber: "BAVP-OLD",
          displayStatus: "EXPIRED",
          endDate: "2026-09-01",
        }),
        cert({ id: "pending", certNumber: "BAVP-PENDING", displayStatus: "PENDING" }),
        cert({ id: "revoked", certNumber: "BAVP-REVOKED", displayStatus: "REVOKED" }),
      ])
    );

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, checked: 9, alerted: true });
    expect(mockNotifyCooldown).toHaveBeenCalledTimes(2);

    const activation = mockNotifyCooldown.mock.calls.find(
      (call) => call[0].title === "BA 证书已生效"
    )?.[0] as { ruleKey: string; lines: string[]; count: number; type: string };
    expect(activation).toMatchObject({
      ruleKey: "ba-certificate-activated:2026-12-08",
      type: "ops",
      count: 2,
    });
    expect(activation.lines.join("\n")).toContain("BAVP-ACT");
    expect(activation.lines.join("\n")).toContain("BAVP-TODAY");

    const expiry = mockNotifyCooldown.mock.calls.find(
      (call) => call[0].title === "BA 证书到期提醒"
    )?.[0] as { ruleKey: string; lines: string[]; count: number; type: string; cooldownMs: number };
    expect(expiry.ruleKey).toMatch(/^ba-certificate-expiry:v2:[0-9a-f]{16}$/);
    expect(expiry).toMatchObject({
      type: "ops",
      count: 4,
      cooldownMs: 7 * 24 * 60 * 60 * 1000,
    });
    const expiryText = expiry.lines.join("\n");
    expect(expiryText).toContain("30 天内到期：1 张");
    expect(expiryText).toContain("7 天内到期：1 张");
    expect(expiryText).toContain("1 天内到期：1 张");
    expect(expiryText).toContain("已过期：1 张");
    expect(expiryText).toContain("BAVP-30");
    expect(expiryText).toContain("BAVP-7");
    expect(expiryText).toContain("BAVP-1");
    expect(expiryText).toContain("BAVP-EXP");
    expect(expiryText).not.toContain("BAVP-OLD");
  });

  it("同一批证书的到期提醒规则键稳定，证书集合变化时更新", async () => {
    const expiring = cert({ id: "exp30", certNumber: "BAVP-30", endDate: "2026-12-31" });
    mockRequest.mockResolvedValue(list([expiring]));

    await scanBaCertificateAlerts(NOW);
    const first = mockNotifyCooldown.mock.calls.find(
      (call) => call[0].title === "BA 证书到期提醒"
    )?.[0].ruleKey;

    await scanBaCertificateAlerts(new Date("2026-12-09T02:00:00Z"));
    const second = mockNotifyCooldown.mock.calls.filter(
      (call) => call[0].title === "BA 证书到期提醒"
    )[1]?.[0].ruleKey;

    mockRequest.mockResolvedValue(
      list([expiring, cert({ id: "exp7", certNumber: "BAVP-7", endDate: "2026-12-15" })])
    );
    await scanBaCertificateAlerts(NOW);
    const third = mockNotifyCooldown.mock.calls.filter(
      (call) => call[0].title === "BA 证书到期提醒"
    )[2]?.[0].ruleKey;

    expect(first).toMatch(/^ba-certificate-expiry:v2:/);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("无生效/到期事项时不发送", async () => {
    mockRequest.mockResolvedValue(
      list([
        cert({ displayStatus: "PENDING" }),
        cert({ displayStatus: "REVOKED" }),
        cert({ displayStatus: "UPCOMING", startDate: "2027-01-01" }),
      ])
    );

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, alerted: false });
    expect(mockNotifyCooldown).not.toHaveBeenCalled();
  });

  it("超过 500 张证书仍完整分页扫描", async () => {
    const certificates = Array.from({ length: 520 }, (_, index) =>
      cert({ id: `cert-${index}`, certNumber: `BAVP-${index}`, endDate: "2027-12-31" })
    );
    mockRequest.mockImplementation(async (_actor, _path, options) => {
      const page = (options as { query: { page: number } }).query.page;
      return {
        ok: true as const,
        status: 200,
        data: {
          items: certificates.slice((page - 1) * 100, page * 100),
          total: certificates.length,
          page,
          pageSize: 100,
        },
      };
    });

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, checked: 520 });
    expect(mockRequest).toHaveBeenCalledTimes(6);
  });

  it("BA 未配置时静默跳过", async () => {
    mockRequest.mockResolvedValue({
      ok: false,
      status: 0,
      code: "NOT_CONFIGURED",
      message: "未配置",
    });

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: false, alerted: false });
    expect(mockNotifyCooldown).not.toHaveBeenCalled();
  });

  it("BA 上游异常时发送扫描失败告警", async () => {
    mockRequest.mockResolvedValue({
      ok: false,
      status: 502,
      code: "UPSTREAM_ERROR",
      message: "BA 服务连接失败",
    });

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, alerted: true, error: "BA 服务连接失败" });
    expect(mockNotifyCooldown).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleKey: "ba-certificate-scan-failed",
        type: "ops",
        title: "BA 证书扫描失败",
      })
    );
  });

  it("显式关闭后不请求 BA", async () => {
    vi.stubEnv("BA_CERTIFICATE_ALERT_ENABLED", "false");

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: false, alerted: false });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("找不到 BA 已同步的扫描 actor 时发送可操作的失败告警", async () => {
    mockAdminFindFirst.mockResolvedValue(null);

    const result = await scanBaCertificateAlerts(NOW);

    expect(result).toMatchObject({ enabled: true, alerted: true });
    expect(result.error).toContain("BA_CERTIFICATE_ALERT_ACTOR_EMAIL");
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockNotifyCooldown).toHaveBeenCalledWith(
      expect.objectContaining({
        ruleKey: "ba-certificate-scan-failed",
        title: "BA 证书扫描失败",
        lines: expect.arrayContaining([
          expect.stringContaining("BA\\_CERTIFICATE\\_ALERT\\_ACTOR\\_EMAIL"),
        ]),
      })
    );
  });
});
