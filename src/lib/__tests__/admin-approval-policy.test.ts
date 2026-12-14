import { describe, expect, it } from "vitest";
import {
  APPROVAL_EXPIRING_SOON_MS,
  APPROVAL_POLICIES,
  APPROVAL_POLICY_KEYS,
  APPROVAL_TTL_MS,
  getApprovalPolicy,
  isApprovalPolicyKey,
  isPointsAdjustApprovalRequired,
  isRedemptionCancelApprovalRequired,
  isSpentReviewApprovalRequired,
} from "@/lib/admin-approval-policy";

describe("admin approval policy", () => {
  it("registers all policy keys", () => {
    for (const key of APPROVAL_POLICY_KEYS) {
      expect(APPROVAL_POLICIES[key].key).toBe(key);
      expect(APPROVAL_POLICIES[key].label).toBeTruthy();
    }
  });

  it("validates policy keys", () => {
    expect(isApprovalPolicyKey("points.adjust")).toBe(true);
    expect(isApprovalPolicyKey("unknown")).toBe(false);
    expect(getApprovalPolicy("unknown")).toBeNull();
  });

  it("applies points adjustment threshold", () => {
    expect(isPointsAdjustApprovalRequired(999)).toBe(false);
    expect(isPointsAdjustApprovalRequired(1000)).toBe(true);
    expect(isPointsAdjustApprovalRequired(-1000)).toBe(true);
  });

  it("applies redemption cancel threshold", () => {
    expect(isRedemptionCancelApprovalRequired(999)).toBe(false);
    expect(isRedemptionCancelApprovalRequired(1000)).toBe(true);
  });

  it("applies spent review threshold", () => {
    expect(isSpentReviewApprovalRequired(4999)).toBe(false);
    expect(isSpentReviewApprovalRequired(5000)).toBe(true);
  });

  it("marks TOTP recovery as owner auto execution and admin-plane permission", () => {
    expect(APPROVAL_POLICIES["totp.recovery.issue"].executionMode).toBe("AUTO");
    expect(APPROVAL_POLICIES["totp.recovery.issue"].requestPermission).toBe("admins:write");
    expect(APPROVAL_POLICIES["admin.delete"].requestPermission).toBe("admins:write");
  });

  it("手机号换绑与账户合并使用独立高风险权限且必须审批", () => {
    expect(APPROVAL_POLICIES["user.phone.change"].requestPermission).toBe(
      "users:phone:request"
    );
    expect(APPROVAL_POLICIES["user.accounts.merge"].requestPermission).toBe("users:merge");
    expect(APPROVAL_POLICIES["user.phone.change"].hidden).toBe(true);
    expect(APPROVAL_POLICIES["user.accounts.merge"].hidden).toBe(true);
    expect(APPROVAL_POLICIES["user.accounts.merge"].executionMode).toBe("AUTO");
  });

  it("管理员状态变更走 owner 审批且隐藏于通用下拉", () => {
    const policy = APPROVAL_POLICIES["admin.status"];
    expect(policy.executionMode).toBe("AUTO");
    expect(policy.requestPermission).toBe("admins:write");
    expect(policy.hidden).toBe(true);
    expect(policy.payloadSchema.safeParse({ adminId: "cjld2cjxh0000qzrmn831i7rn", status: "DISABLED" }).success).toBe(true);
    expect(policy.payloadSchema.safeParse({ adminId: "cjld2cjxh0000qzrmn831i7rn", status: "BANNED" }).success).toBe(false);
  });

  it("临期窗口必须显著短于审批有效期", () => {
    expect(APPROVAL_EXPIRING_SOON_MS).toBeLessThan(APPROVAL_TTL_MS);
    expect(APPROVAL_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(APPROVAL_EXPIRING_SOON_MS).toBe(2 * 60 * 60 * 1000);
  });
});
