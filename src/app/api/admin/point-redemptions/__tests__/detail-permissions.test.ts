import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { permissionMock, getRedemptionTimelineMock } = vi.hoisted(() => ({
  permissionMock: vi.fn(),
  getRedemptionTimelineMock: vi.fn(),
}));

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
vi.mock("@/lib/validation", () => ({
  validateCUID: vi.fn().mockReturnValue(true),
  invalidIdResponse: () => new Response(null, { status: 400 }),
}));
vi.mock("@/lib/redemption-state-machine", () => ({
  getRedemptionTimeline: (...args: unknown[]) => getRedemptionTimelineMock(...args),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { GET as getRedemptionDetail } from "../[id]/route";

const detail = {
  id: "rd-1",
  status: "RETURNED",
  recipient: "张三",
  phone: "13800138000",
  address: "上海市",
  afterSalesReason: "商品破损",
  afterSalesReviewNote: null,
  afterSalesImages: [],
  returnWaybillNo: "SF123",
  returnCarrier: "顺丰",
  inspectionNote: null,
  events: [],
};

const context = { params: Promise.resolve({ id: "rd-1" }) };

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

describe("GET /api/admin/point-redemptions/[id] 售后权限范围", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("仅售后权限：可查看售后记录详情", async () => {
    mockAfterSalesOnly();
    getRedemptionTimelineMock.mockResolvedValue(detail);

    const res = await getRedemptionDetail(
      new NextRequest("http://localhost/api/admin/point-redemptions/rd-1"),
      context
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.afterSalesReason).toBe("商品破损");
    expect(body.data.phone).toBe("138****8000");
  });

  it("仅售后权限：普通兑换记录返回 403", async () => {
    mockAfterSalesOnly();
    getRedemptionTimelineMock.mockResolvedValue({ ...detail, status: "PENDING" });

    const res = await getRedemptionDetail(
      new NextRequest("http://localhost/api/admin/point-redemptions/rd-1"),
      context
    );

    expect(res.status).toBe(403);
  });

  it("兑换读取权限：可查看普通兑换记录", async () => {
    mockReadAll();
    getRedemptionTimelineMock.mockResolvedValue({ ...detail, status: "PENDING" });

    const res = await getRedemptionDetail(
      new NextRequest("http://localhost/api/admin/point-redemptions/rd-1"),
      context
    );

    expect(res.status).toBe(200);
  });
});
