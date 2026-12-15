import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { apiConsole } from "@/lib/logger";
import {
  resetMiniprogramUnionIdWarningState,
  warnMiniprogramUnionIdMissing,
} from "@/lib/wechat-unionid-warning";

const mockWarn = apiConsole.warn as ReturnType<typeof vi.fn>;

describe("warnMiniprogramUnionIdMissing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMiniprogramUnionIdWarningState();
  });

  it("首次缺失告警，节流窗口内不重复，窗口后可再次告警", () => {
    const t0 = 1_000_000;
    expect(warnMiniprogramUnionIdMissing("wechat-mp-skin", "wx-app", t0)).toBe(true);
    expect(warnMiniprogramUnionIdMissing("wechat-mp-skin", "wx-app", t0 + 1000)).toBe(false);
    expect(warnMiniprogramUnionIdMissing("wechat-mp-skin", "wx-app", t0 + 61 * 60 * 1000)).toBe(
      true
    );
    expect(mockWarn).toHaveBeenCalledTimes(2);
    expect(mockWarn).toHaveBeenCalledWith(
      "[MiniprogramLogin] code2session 未返回 unionid，请确认该小程序已绑定到微信开放平台账号",
      { clientId: "wechat-mp-skin", appId: "wx-app" }
    );
  });

  it("不同 clientId 独立节流", () => {
    const t0 = 1_000_000;
    expect(warnMiniprogramUnionIdMissing("wechat-mp-skin", "wx-app-1", t0)).toBe(true);
    expect(warnMiniprogramUnionIdMissing("wechat-mp-points", "wx-app-2", t0 + 1000)).toBe(true);
    expect(mockWarn).toHaveBeenCalledTimes(2);
  });
});
