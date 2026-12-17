import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config.mjs";

describe("next image config", () => {
  it("允许商品主图使用的 quality=90", () => {
    expect(nextConfig.images?.qualities).toContain(75);
    expect(nextConfig.images?.qualities).toContain(90);
  });
});

describe("管理端 API 响应头", () => {
  it("统一禁止缓存敏感响应", async () => {
    const rules = await nextConfig.headers();
    const adminRule = rules.find((rule) => rule.source === "/api/admin/:path*");
    const headers = Object.fromEntries(
      adminRule?.headers.map((header) => [header.key, header.value]) ?? []
    );

    expect(headers["Cache-Control"]).toBe("no-store, private, no-transform");
    expect(headers.Pragma).toBe("no-cache");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });
});
