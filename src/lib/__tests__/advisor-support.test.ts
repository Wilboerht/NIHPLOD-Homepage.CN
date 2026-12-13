import { describe, expect, it } from "vitest";
import {
  ADVISOR_HANDOFF_MESSAGE,
  buildAdvisorHandoffMessage,
  hasAdvisorAccess,
  hasAdvisorHumanAccess,
  isAdvisorHandoffRequest,
} from "@/lib/advisor-support";

describe("advisor support helpers", () => {
  it("uses readable handoff copy without replacement characters", () => {
    expect(ADVISOR_HANDOFF_MESSAGE).toContain("转接人工顾问");
    expect(ADVISOR_HANDOFF_MESSAGE).not.toMatch(/\?{4,}/);
    expect(ADVISOR_HANDOFF_MESSAGE).not.toContain("\uFFFD");
  });

  it("非服务时间文案不声称已转接，并带服务时段", () => {
    const service = { open: false, label: "工作日 10:30–18:00" };
    for (const kind of ["request", "image", "failure"] as const) {
      const text = buildAdvisorHandoffMessage(kind, service);
      expect(text).toContain("已记录人工请求");
      expect(text).toContain("工作日 10:30–18:00");
      expect(text).not.toContain("已为您转接");
      expect(text).not.toMatch(/\?{4,}/);
      expect(text).not.toContain("\uFFFD");
    }
  });

  it("服务时间内沿用原先的转接文案", () => {
    const service = { open: true, label: "工作日 10:30–18:00" };
    expect(buildAdvisorHandoffMessage("request", service)).toContain("已为您转接");
    expect(buildAdvisorHandoffMessage("image", service)).toContain("已为您转接");
    expect(buildAdvisorHandoffMessage("failure", service)).toContain("已为您转接");
  });

  it("allows silver and above only", () => {
    expect(hasAdvisorAccess("REGULAR")).toBe(false);
    expect(hasAdvisorAccess("SILVER")).toBe(true);
    expect(hasAdvisorAccess("GOLD")).toBe(true);
    expect(hasAdvisorAccess("DIAMOND")).toBe(true);
  });

  it("人工专属顾问仅钻石卡", () => {
    expect(hasAdvisorHumanAccess("REGULAR")).toBe(false);
    expect(hasAdvisorHumanAccess("SILVER")).toBe(false);
    expect(hasAdvisorHumanAccess("GOLD")).toBe(false);
    expect(hasAdvisorHumanAccess("ADVANCED")).toBe(false);
    expect(hasAdvisorHumanAccess("DIAMOND")).toBe(true);
  });

  it("识别明确的转人工命令", () => {
    for (const text of [
      "转人工",
      "帮我转人工",
      "麻烦帮我转接人工客服",
      "请转人工，谢谢",
      "我要人工客服",
      "能帮我转人工吗？",
      "人工客服在吗",
      "找人工",
      "真人客服",
      "转人工吧",
    ]) {
      expect(isAdvisorHandoffRequest(text), text).toBe(true);
    }
  });

  it("不把咨询/否定/转述误判为转人工", () => {
    for (const text of [
      "人工客服几点上班？",
      "人工客服周末在吗",
      "人工客服怎么联系",
      "你们有人工客服吗",
      "我不想转人工",
      "不用转人工",
      "不需要人工客服",
      "先不转人工",
      "人工客服说让我等消息",
      "转人工后还需要等多久",
      "怎么转人工",
      "如何转人工",
    ]) {
      expect(isAdvisorHandoffRequest(text), text).toBe(false);
    }
  });
});
