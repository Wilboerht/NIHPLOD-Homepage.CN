import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, permissionMock } = vi.hoisted(() => ({
  prismaMock: {
    pointRedemption: {
      findMany: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    pointBalance: { aggregate: vi.fn() },
  },
  permissionMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ default: prismaMock, prisma: prismaMock }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn().mockResolvedValue({
    id: "admin-1",
    email: "admin@test.com",
    name: "Admin",
    role: "support",
    permissionOverrides: [],
  }),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/admin-permissions", () => ({
  hasAdminPermission: (...args: unknown[]) => permissionMock(...args),
}));
vi.mock("@/lib/admin-totp", () => ({
  requireAdminStepUp: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLogStrict: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { AFTER_SALES_QUEUE_STATUSES, AFTER_SALES_STATUSES } from "@/lib/redemption-meta";
import { GET as listRedemptions } from "../route";
import { GET as exportRedemptions } from "../export/route";

function createRequest(path: string) {
  return new NextRequest(`http://localhost${path}`);
}

function mockAfterSalesOnly() {
  permissionMock.mockImplementation(
    (_admin: unknown, permission: string) => permission === "redemptions:after-sales"
  );
}

function mockReadAll() {
  permissionMock.mockImplementation(
    (_admin: unknown, permission: string) =>
      permission === "redemptions:read" || permission === "redemptions:after-sales"
  );
}

function mockEmptyList() {
  prismaMock.pointRedemption.findMany.mockResolvedValue([]);
  prismaMock.pointRedemption.count.mockResolvedValue(0);
  prismaMock.pointRedemption.groupBy.mockResolvedValue([]);
  prismaMock.pointBalance.aggregate.mockResolvedValue({ _sum: { available: 0 } });
}

const EXPECTED_AFTER_SALES_IN = expect.arrayContaining([...AFTER_SALES_STATUSES]);
const EXPECTED_ACTIVE_IN = expect.arrayContaining([...AFTER_SALES_QUEUE_STATUSES]);

describe("GET /api/admin/point-redemptions 售后权限范围", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEmptyList();
  });

  it("仅售后权限：ACTIVE 只查询处理中售后状态", async () => {
    mockAfterSalesOnly();

    const res = await listRedemptions(createRequest("/api/admin/point-redemptions?status=ACTIVE"));
    const body = await res.json();

    expect(res.status).toBe(200);
    const where = prismaMock.pointRedemption.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      AND: [
        { AND: [{}, { status: { in: EXPECTED_AFTER_SALES_IN } }] },
        { status: { in: EXPECTED_ACTIVE_IN } },
      ],
    });
    expect(prismaMock.pointRedemption.groupBy).toHaveBeenCalledWith({
      by: ["status"],
      _count: true,
      where: { AND: [{}, { status: { in: EXPECTED_AFTER_SALES_IN } }] },
    });
    expect(body.data.counts.PENDING).toBe(0);
  });

  it("仅售后权限：未指定状态时只查询售后状态", async () => {
    mockAfterSalesOnly();

    const res = await listRedemptions(createRequest("/api/admin/point-redemptions"));

    expect(res.status).toBe(200);
    const where = prismaMock.pointRedemption.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ AND: [{}, { status: { in: EXPECTED_AFTER_SALES_IN } }] });
  });

  it("仅售后权限：请求普通兑换状态返回 403 且不查询", async () => {
    mockAfterSalesOnly();

    const res = await listRedemptions(createRequest("/api/admin/point-redemptions?status=PENDING"));

    expect(res.status).toBe(403);
    expect(prismaMock.pointRedemption.findMany).not.toHaveBeenCalled();
  });

  it("兑换读取权限：ACTIVE 不受售后范围限制", async () => {
    mockReadAll();

    const res = await listRedemptions(createRequest("/api/admin/point-redemptions?status=ACTIVE"));

    expect(res.status).toBe(200);
    const where = prismaMock.pointRedemption.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ AND: [{}, { status: { in: EXPECTED_ACTIVE_IN } }] });
  });
});

describe("GET /api/admin/point-redemptions/export 售后权限范围", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEmptyList();
  });

  it("仅售后权限：可导出处理中售后", async () => {
    mockAfterSalesOnly();

    const res = await exportRedemptions(
      createRequest("/api/admin/point-redemptions/export?status=ACTIVE")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    const where = prismaMock.pointRedemption.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      AND: [
        { AND: [{}, { status: { in: EXPECTED_AFTER_SALES_IN } }] },
        { status: { in: EXPECTED_ACTIVE_IN } },
      ],
    });
  });

  it("仅售后权限：导出普通兑换状态返回 403 且不查询", async () => {
    mockAfterSalesOnly();

    const res = await exportRedemptions(
      createRequest("/api/admin/point-redemptions/export?status=PENDING")
    );

    expect(res.status).toBe(403);
    expect(prismaMock.pointRedemption.findMany).not.toHaveBeenCalled();
  });
});
