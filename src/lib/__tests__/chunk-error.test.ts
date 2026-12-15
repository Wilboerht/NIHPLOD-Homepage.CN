// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { isChunkLoadError, reloadOnceForChunkError } from "../chunk-error";

describe("chunk-error", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it("识别常见 chunk 加载错误", () => {
    expect(isChunkLoadError(new Error("Loading chunk 123 failed"))).toBe(true);
    expect(isChunkLoadError(new Error("Failed to fetch dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new Error("普通错误"))).toBe(false);
    expect(isChunkLoadError("Failed to load chunk /_next/static/chunks/app.js")).toBe(true);
  });

  it("chunk 错误触发一次刷新并遵守冷却时间", () => {
    const reload = vi.fn();
    const error = new Error("Loading chunk 1 failed");

    expect(reloadOnceForChunkError(error, { reload, now: 1_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkError(error, { reload, now: 10_000 })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkError(error, { reload, now: 40_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("非 chunk 错误不刷新", () => {
    const reload = vi.fn();
    expect(reloadOnceForChunkError(new Error("普通错误"), { reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
