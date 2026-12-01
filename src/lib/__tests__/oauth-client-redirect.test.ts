import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedRedirectUri } from "@/lib/oauth-client";

describe("OAuth redirect URI validation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("非生产环境允许 loopback HTTP 回调", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(isAllowedRedirectUri("http://localhost:3002/api/auth/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:3001/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://[::1]:3001/callback")).toBe(true);
  });

  it("生产环境拒绝所有 HTTP 回调", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(isAllowedRedirectUri("http://localhost:3002/api/auth/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://app.example.com/callback")).toBe(true);
  });

  it("拒绝 fragment、内嵌凭据和非 loopback HTTP", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(isAllowedRedirectUri("http://evil.example.com/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pass@app.example.com/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://app.example.com/callback#fragment")).toBe(false);
  });
});
