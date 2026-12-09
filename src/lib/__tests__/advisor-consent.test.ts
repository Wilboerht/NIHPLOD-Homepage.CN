import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { advisorAiConsent: prismaMock },
}));

import {
  ADVISOR_AI_CONSENT_VERSION,
  getAdvisorAiConsent,
  hasAdvisorAiConsent,
  recordAdvisorAiConsent,
} from "@/lib/advisor-consent";

describe("advisor AI consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requires the current consent version", async () => {
    prismaMock.findUnique.mockResolvedValue({ version: "old-version" });
    await expect(hasAdvisorAiConsent("user-1")).resolves.toBe(false);

    prismaMock.findUnique.mockResolvedValue({ version: ADVISOR_AI_CONSENT_VERSION });
    await expect(hasAdvisorAiConsent("user-1")).resolves.toBe(true);
  });

  it("returns the stored consent record", async () => {
    const record = { version: ADVISOR_AI_CONSENT_VERSION, grantedAt: new Date() };
    prismaMock.findUnique.mockResolvedValue(record);
    await expect(getAdvisorAiConsent("user-1")).resolves.toBe(record);
  });

  it("upserts a consent record without requiring an IP", async () => {
    prismaMock.upsert.mockResolvedValue({
      version: ADVISOR_AI_CONSENT_VERSION,
      grantedAt: new Date(),
    });

    await recordAdvisorAiConsent({ userId: "user-1", userAgent: "test-agent" });

    expect(prismaMock.upsert).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      create: expect.objectContaining({
        userId: "user-1",
        version: ADVISOR_AI_CONSENT_VERSION,
        userAgent: "test-agent",
      }),
      update: expect.objectContaining({
        version: ADVISOR_AI_CONSENT_VERSION,
        userAgent: "test-agent",
      }),
    });
  });
});
