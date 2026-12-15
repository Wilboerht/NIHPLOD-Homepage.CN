import { describe, expect, it } from "vitest";
import { normalizeAdminEmail } from "@/lib/admin-email";
import { AdminLoginSchema } from "@/schemas/api";

describe("admin email normalization", () => {
  it("normalizes admin emails before storage or lookup", () => {
    expect(normalizeAdminEmail("  Owner@Example.COM ")).toBe("owner@example.com");
  });

  it("AdminLoginSchema trims and lowercases email", () => {
    const parsed = AdminLoginSchema.parse({
      email: "  Owner@Example.COM ",
      password: "secret",
    });
    expect(parsed.email).toBe("owner@example.com");
  });
});
