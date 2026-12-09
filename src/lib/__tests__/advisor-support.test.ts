import { describe, expect, it } from "vitest";
import { ADVISOR_HANDOFF_MESSAGE, hasAdvisorAccess } from "@/lib/advisor-support";

describe("advisor support helpers", () => {
  it("uses readable handoff copy without replacement characters", () => {
    expect(ADVISOR_HANDOFF_MESSAGE).toContain("转接人工顾问");
    expect(ADVISOR_HANDOFF_MESSAGE).not.toMatch(/\?{4,}/);
    expect(ADVISOR_HANDOFF_MESSAGE).not.toContain("\uFFFD");
  });

  it("allows silver and above only", () => {
    expect(hasAdvisorAccess("REGULAR")).toBe(false);
    expect(hasAdvisorAccess("SILVER")).toBe(true);
    expect(hasAdvisorAccess("GOLD")).toBe(true);
    expect(hasAdvisorAccess("DIAMOND")).toBe(true);
  });
});
