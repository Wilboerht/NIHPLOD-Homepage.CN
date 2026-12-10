import { describe, expect, it } from "vitest";
import { formatMailError } from "@/lib/email/errors";

describe("formatMailError", () => {
  it("拼接 IMAP 响应状态与响应文本", () => {
    const error = Object.assign(new Error("Command failed"), {
      responseStatus: "NO",
      responseText: "LOGIN failed",
    });
    expect(formatMailError(error)).toBe("Command failed · NO · LOGIN failed");
  });

  it("标记认证失败与错误码", () => {
    const error = Object.assign(new Error("Auth failed"), {
      authenticationFailed: true,
      code: "AUTHENTICATIONFAILED",
    });
    expect(formatMailError(error)).toContain("authenticationFailed");
    expect(formatMailError(error)).not.toContain("code=AUTHENTICATIONFAILED");
  });

  it("压缩换行并限制长度", () => {
    const result = formatMailError(new Error(`line1\nline2\n${"x".repeat(400)}`), 20);
    expect(result).not.toContain("\n");
    expect(result.length).toBeLessThanOrEqual(20);
  });
});
