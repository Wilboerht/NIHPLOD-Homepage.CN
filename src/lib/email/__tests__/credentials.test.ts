import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptEmailSecret,
  encryptEmailSecret,
  isEmailCredentialKeyConfigured,
} from "@/lib/email/credentials";

describe("email credential encryption", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("缺少密钥时拒绝加解密", () => {
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "");
    expect(isEmailCredentialKeyConfigured()).toBe(false);
    expect(() => encryptEmailSecret("secret")).toThrow();
  });

  it("AES-GCM 加密后可解密且不包含明文", () => {
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "x".repeat(32));
    const encrypted = encryptEmailSecret("p@ssw0rd");
    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(encrypted).not.toContain("p@ssw0rd");
    expect(decryptEmailSecret(encrypted)).toBe("p@ssw0rd");
  });

  it("密钥变化后无法解密旧数据", () => {
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "a".repeat(32));
    const encrypted = encryptEmailSecret("secret");
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "b".repeat(32));
    expect(() => decryptEmailSecret(encrypted)).toThrow();
  });

  it("拒绝非法格式", () => {
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "x".repeat(32));
    expect(() => decryptEmailSecret("plain-text")).toThrow();
  });

  it("轮换密钥时可以用 previous key 解密旧凭据", () => {
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "a".repeat(32));
    const encrypted = encryptEmailSecret("secret");

    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY", "b".repeat(32));
    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS", "a".repeat(32));
    expect(decryptEmailSecret(encrypted)).toBe("secret");

    vi.stubEnv("EMAIL_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS", "");
    expect(() => decryptEmailSecret(encrypted)).toThrow();
  });
});
