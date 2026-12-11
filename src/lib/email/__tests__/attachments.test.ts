import { describe, expect, it } from "vitest";
import { resolveInlineImageContentType } from "@/lib/email/attachments";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=",
  "base64"
);

describe("resolveInlineImageContentType", () => {
  it("规范化带参数的 MIME 与常见别名", () => {
    expect(resolveInlineImageContentType("image/JPEG; name=a.jpg", "a.jpg")).toBe("image/jpeg");
    expect(resolveInlineImageContentType("image/jpg", "a.jpg")).toBe("image/jpeg");
    expect(resolveInlineImageContentType("image/x-png", "a.png")).toBe("image/png");
  });

  it("通用类型按扩展名回退", () => {
    expect(resolveInlineImageContentType("application/octet-stream", "photo.webp")).toBe(
      "image/webp"
    );
    expect(resolveInlineImageContentType(null, "photo.avif")).toBe("image/avif");
  });

  it("无扩展名时按文件头嗅探", () => {
    expect(resolveInlineImageContentType("application/octet-stream", "blob", PNG)).toBe("image/png");
    expect(resolveInlineImageContentType("", "blob", PNG)).toBe("image/png");
  });

  it("拒绝 SVG、显式非图片类型与未知二进制", () => {
    expect(resolveInlineImageContentType("image/svg+xml", "a.svg")).toBeNull();
    expect(resolveInlineImageContentType("text/plain", "a.png")).toBeNull();
    expect(
      resolveInlineImageContentType("application/octet-stream", "a.bin", Buffer.from("hello"))
    ).toBeNull();
  });
});
