import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createPinnedLookup,
  describeOutboundError,
  isPublicAddress,
  postPublicHttps,
} from "@/lib/outbound-http";

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock("node:dns", () => ({ promises: { lookup } }));

describe("isPublicAddress", () => {
  it("拒绝私网、回环、链路本地和保留地址", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it("允许公网 IPv4/IPv6", () => {
    expect(isPublicAddress("93.184.216.34")).toBe(true);
    expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
  });
});

describe("postPublicHttps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("DNS 解析到私网地址时 fail-closed，不发起请求", async () => {
    lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(
      postPublicHttps("https://evil.example.com/hook", { method: "POST" })
    ).rejects.toThrow("OUTBOUND_PRIVATE_ADDRESS");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("仅允许 https 且拒绝 URL 内嵌凭据", async () => {
    await expect(postPublicHttps("http://example.com", {})).rejects.toThrow("OUTBOUND_HTTPS_ONLY");
    await expect(postPublicHttps("https://user:pass@example.com", {})).rejects.toThrow(
      "OUTBOUND_CREDENTIALS_FORBIDDEN"
    );
  });

  it("支持 undici autoSelectFamily 的 all=true lookup 回调", () => {
    const pinned = { address: "93.184.216.34", family: 4 as const };
    const lookupFn = createPinnedLookup(pinned);
    const calls: unknown[][] = [];
    lookupFn(
      "example.com",
      { all: true },
      (...args: unknown[]) => calls.push(args)
    );
    lookupFn(
      "example.com",
      { all: false },
      (...args: unknown[]) => calls.push(args)
    );
    expect(calls[0]).toEqual([null, [pinned]]);
    expect(calls[1]).toEqual([null, pinned.address, pinned.family]);
  });

  it("网络错误包含底层 cause 便于排查", () => {
    const error = new TypeError("fetch failed", {
      cause: Object.assign(new Error("Invalid IP address: undefined"), {
        code: "ERR_INVALID_IP_ADDRESS",
      }),
    });
    expect(describeOutboundError(error)).toContain("fetch failed");
    expect(describeOutboundError(error)).toContain("ERR_INVALID_IP_ADDRESS");
    expect(describeOutboundError(error)).toContain("Invalid IP address");
  });
});
