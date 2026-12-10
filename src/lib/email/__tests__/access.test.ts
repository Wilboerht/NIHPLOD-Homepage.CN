import { describe, expect, it } from "vitest";
import { canAccessEmailAccount, emailAccountAccessWhere } from "@/lib/email/access";

describe("email account ACL", () => {
  it("lets owner access every account", () => {
    expect(canAccessEmailAccount("owner", [])).toBe(true);
    expect(canAccessEmailAccount("owner", ["support"])).toBe(true);
  });

  it("checks allowed roles for non-owner admins", () => {
    expect(canAccessEmailAccount("admin", ["admin", "ops"])).toBe(true);
    expect(canAccessEmailAccount("ops", ["admin"])).toBe(false);
    expect(canAccessEmailAccount("support", null)).toBe(false);
    expect(canAccessEmailAccount("hr", ["hr"])).toBe(true);
  });

  it("builds an account-scoped where clause", () => {
    expect(emailAccountAccessWhere("owner")).toEqual({});
    expect(emailAccountAccessWhere("ops")).toEqual({
      account: { allowedRoles: { has: "ops" } },
    });
  });
});
