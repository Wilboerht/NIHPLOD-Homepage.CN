import { describe, expect, it } from "vitest";
import { sendTemplateSchema } from "./schema";

const report = {
  userId: "user01",
  score: 82,
  primaryConcern: "色斑",
  reportUrl: "https://smart.example.com/reports/session-1",
};

describe("sendTemplateSchema", () => {
  it("兼容旧版报告完成参数", () => {
    const result = sendTemplateSchema.safeParse(report);
    expect(result.success).toBe(true);
    expect(result.data?.templateType).toBe("report_ready");
  });

  it("报告完成缺少必要字段时拒绝", () => {
    expect(sendTemplateSchema.safeParse({ userId: "user01" }).success).toBe(false);
  });

  it("接受复测和生命周期参数", () => {
    expect(sendTemplateSchema.safeParse({
      userId: "user01",
      templateType: "retest",
      lastTestAt: "2026-11-01T00:00:00.000Z",
      dedupeKey: "retest:session-1:user01",
    }).success).toBe(true);
    expect(sendTemplateSchema.safeParse({
      userId: "user01",
      templateType: "lifecycle_day3",
      productName: "产品 A",
    }).success).toBe(true);
  });
});
