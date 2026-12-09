import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAllowedMailHostSuffixes,
  isAllowedMailHost,
  isValidEmailAddress,
  normalizeEmailAddress,
  splitEmailList,
} from "@/lib/email/address";

describe("email address helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("校验并规范化邮箱地址", () => {
    expect(isValidEmailAddress("Service@Nihplod.cn")).toBe(true);
    expect(normalizeEmailAddress("  Service@Nihplod.cn ")).toBe("service@nihplod.cn");
    expect(isValidEmailAddress("not-an-email")).toBe(false);
    expect(isValidEmailAddress("a@b")).toBe(false);
  });

  it("拆分收件人列表并去空", () => {
    expect(splitEmailList("a@x.com, b@x.com；c@x.com\n a@x.com")).toEqual([
      "a@x.com",
      "b@x.com",
      "c@x.com",
      "a@x.com",
    ]);
  });

  it("邮件服务器只允许白名单后缀", () => {
    expect(isAllowedMailHost("imap.qiye.aliyun.com")).toBe(true);
    expect(isAllowedMailHost("smtp.mxhichina.com")).toBe(true);
    expect(isAllowedMailHost("evil.example.com")).toBe(false);
    expect(isAllowedMailHost("127.0.0.1")).toBe(false);
    expect(isAllowedMailHost("qiye.aliyun.com.evil.com")).toBe(false);
  });

  it("支持通过环境变量追加白名单后缀", () => {
    vi.stubEnv("EMAIL_ALLOWED_HOST_SUFFIXES", "example.com, custom.test");
    expect(getAllowedMailHostSuffixes()).toEqual(["example.com", "custom.test"]);
    expect(isAllowedMailHost("mail.example.com")).toBe(true);
    expect(isAllowedMailHost("smtp.qiye.aliyun.com")).toBe(false);
  });
});
