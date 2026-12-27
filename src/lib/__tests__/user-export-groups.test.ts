import { describe, expect, it } from "vitest";
import { normalizeUserExportGroups } from "@/lib/user-export";

describe("normalizeUserExportGroups", () => {
  it("默认导出会裁剪无权限的细分分组，不报错", () => {
    const result = normalizeUserExportGroups(undefined, false, false, false, false);
    expect(result.groups).not.toContain("supportChat");
    expect(result.groups).not.toContain("advisorProfile");
    expect(result.groups).not.toContain("advisorDiary");
    expect(result.forbidden).toEqual([]);
  });

  it("显式请求无权限分组时标记 forbidden 交由 API 返回 403", () => {
    const result = normalizeUserExportGroups(
      "profile,advisorDiary,advisorProfile,supportChat",
      true,
      false,
      false,
      false
    );
    expect(result.forbidden).toEqual(
      expect.arrayContaining(["advisorDiary", "advisorProfile", "supportChat"])
    );
  });

  it("缺少 users:sensitive:read 时不得导出测肤健康分组", () => {
    const result = normalizeUserExportGroups(
      "profile,advisorSessions,advisorDiary,advisorFullAnalysis,advisorProfile",
      true,
      true,
      true,
      false,
      false
    );
    expect(result.forbidden).toEqual(
      expect.arrayContaining([
        "advisorSessions",
        "advisorDiary",
        "advisorFullAnalysis",
        "advisorProfile",
      ])
    );
  });

  it("具备对应权限时允许导出细分分组", () => {
    const result = normalizeUserExportGroups(
      "profile,advisorProfile,supportChat",
      false,
      false,
      true,
      true
    );
    expect(result.forbidden).toEqual([]);
    expect(result.groups).toContain("advisorProfile");
    expect(result.groups).toContain("supportChat");
  });
});
