import { describe, expect, it } from "vitest";
import { resolveThreadRoot } from "@/lib/email/threads";

describe("resolveThreadRoot", () => {
  it("uses the first reference as the thread root", () => {
    expect(
      resolveThreadRoot({
        messageId: "<c@example.com>",
        inReplyTo: "<b@example.com>",
        references: "<a@example.com> <b@example.com>",
      })
    ).toBe("<a@example.com>");
  });

  it("falls back to inReplyTo and then messageId", () => {
    expect(resolveThreadRoot({ inReplyTo: "<b@example.com>" })).toBe("<b@example.com>");
    expect(resolveThreadRoot({ messageId: "<c@example.com>" })).toBe("<c@example.com>");
  });

  it("returns null when no headers exist", () => {
    expect(resolveThreadRoot({})).toBeNull();
    expect(resolveThreadRoot({ references: "   " })).toBeNull();
  });
});
