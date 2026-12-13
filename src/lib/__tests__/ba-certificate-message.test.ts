import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildBaCertificatePendingReviewMessage,
  isBaCertificateAlertEnabled,
} from "@/lib/ba-certificate-message";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildBaCertificatePendingReviewMessage", () => {
  it("包含提交来源、提交人与管理端链接", () => {
    const message = buildBaCertificatePendingReviewMessage({
      certNumber: "BAVP-1",
      companyName: "测试公司",
      shopName: "测试店铺",
      startDate: "2026-12-08",
      endDate: "2026-12-31",
      submittedBy: "张三",
      source: "BA 工作台",
    });

    expect(message?.title).toBe("BA 证书待审核");
    expect(message?.lines).toEqual(
      expect.arrayContaining([
        "- 证书编号：BAVP-1",
        "- 企业/店铺：测试公司 / 测试店铺",
        "- 有效期：2026-12-08 ~ 2026-12-31",
        "- 提交人：张三",
        "- 提交来源：BA 工作台",
        "- 当前状态：待审核",
        "- 管理端：https://nihplod.cn/admin/subsites/ba/certificates?q=BAVP-1",
      ])
    );
  });

  it("缺少证书编号时不生成通知", () => {
    expect(buildBaCertificatePendingReviewMessage({ certNumber: "  " })).toBeNull();
  });
});

describe("isBaCertificateAlertEnabled", () => {
  it("未配置时默认开启，显式关闭值才禁用", () => {
    vi.stubEnv("BA_CERTIFICATE_ALERT_ENABLED", "");
    expect(isBaCertificateAlertEnabled()).toBe(true);

    vi.stubEnv("BA_CERTIFICATE_ALERT_ENABLED", "true");
    expect(isBaCertificateAlertEnabled()).toBe(true);

    vi.stubEnv("BA_CERTIFICATE_ALERT_ENABLED", "off");
    expect(isBaCertificateAlertEnabled()).toBe(false);
  });
});
