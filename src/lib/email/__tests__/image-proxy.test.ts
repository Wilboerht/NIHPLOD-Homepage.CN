import { describe, expect, it } from "vitest";
import { isPublicIpAddress } from "@/lib/email/image-proxy";
import { buildEmailImageProxyUrl } from "@/lib/email/image-proxy-links";

describe("email image proxy", () => {
  it("只放行公网地址", () => {
    expect(isPublicIpAddress("8.8.8.8")).toBe(true);
    expect(isPublicIpAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicIpAddress("127.0.0.1")).toBe(false);
    expect(isPublicIpAddress("10.0.0.1")).toBe(false);
    expect(isPublicIpAddress("169.254.169.254")).toBe(false);
    expect(isPublicIpAddress("172.16.0.1")).toBe(false);
    expect(isPublicIpAddress("192.168.1.1")).toBe(false);
    expect(isPublicIpAddress("224.0.0.1")).toBe(false);
    expect(isPublicIpAddress("::1")).toBe(false);
    expect(isPublicIpAddress("fc00::1")).toBe(false);
    expect(isPublicIpAddress("fe80::1")).toBe(false);
    expect(isPublicIpAddress("2001:db8::1")).toBe(false);
    expect(isPublicIpAddress("::ffff:127.0.0.1")).toBe(false);
  });

  it("拒绝展开/补零形式的私网 IPv6 地址", () => {
    expect(isPublicIpAddress("0:0:0:0:0:0:0:1")).toBe(false);
    expect(isPublicIpAddress("0000:0000:0000:0000:0000:0000:0000:0001")).toBe(false);
    expect(isPublicIpAddress("0:0:0:0:0:ffff:7f00:1")).toBe(false);
    expect(isPublicIpAddress("FD00:0000:0000:0000:0000:0000:0000:0001")).toBe(false);
  });

  it("协议相对图片地址转为 https 代理 URL", () => {
    expect(buildEmailImageProxyUrl("//cdn.example.com/a.png")).toBe(
      `/api/admin/email/images/proxy?url=${encodeURIComponent("https://cdn.example.com/a.png")}`
    );
  });

  it("解码 HTML 实体后再生成代理 URL", () => {
    expect(buildEmailImageProxyUrl("https://cdn.example.com/a.png?a=1&amp;b=2")).toBe(
      `/api/admin/email/images/proxy?url=${encodeURIComponent(
        "https://cdn.example.com/a.png?a=1&b=2"
      )}`
    );
  });
});
