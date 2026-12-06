import { describe, expect, it } from "vitest";
import { getStatusLabel, getStatusVariant } from "@/lib/admin-status";

describe("admin-status 业务口径", () => {
  it("兑换履约列表使用已发货口径", () => {
    expect(getStatusLabel("redemptionFulfillment", "FULFILLED")).toBe("已发货");
    expect(getStatusLabel("redemptionFulfillment", "PENDING")).toBe("待履约");
  });

  it("BA 证书状态集中在 admin-status", () => {
    expect(getStatusLabel("baCertificate", "UPCOMING")).toBe("待生效");
    expect(getStatusLabel("baCertificate", "ISSUED")).toBe("已签发");
    expect(getStatusVariant("baCertificate", "REVOKED")).toBe("danger");
  });

  it("未知状态回退原文", () => {
    expect(getStatusLabel("baCertificate", "SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});
