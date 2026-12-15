import { describe, expect, it } from "vitest";
import { BODY_LIMITS, getBodyLimitForPath } from "../body-limits";

describe("body-limits", () => {
  it("allows draft attachment uploads up to the email send limit", () => {
    expect(getBodyLimitForPath("/api/admin/email/drafts/draft-1/attachments")).toBe(
      BODY_LIMITS.emailSend
    );
    expect(getBodyLimitForPath("/api/admin/email/drafts/draft-1/attachments/")).toBe(
      BODY_LIMITS.emailSend
    );
  });

  it("keeps generic admin JSON routes at the admin limit", () => {
    expect(getBodyLimitForPath("/api/admin/email/drafts")).toBe(BODY_LIMITS.adminJson);
  });
});
