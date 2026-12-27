import { describe, expect, it } from "vitest";
import { cronExpressionMatches, findLatestCronMatch } from "@/lib/cron-schedule";

describe("cron-schedule", () => {
  const timeZone = "Asia/Shanghai";

  it("matches exact minute/hour in Asia/Shanghai", () => {
    // 2026-12-27 09:00 Asia/Shanghai = 01:00 UTC
    const date = new Date("2026-12-27T01:00:20.000Z");
    expect(cronExpressionMatches(date, "0 9 * * *", timeZone)).toBe(true);
    expect(cronExpressionMatches(date, "1 9 * * *", timeZone)).toBe(false);
  });

  it("supports wildcard and step expressions", () => {
    const date = new Date("2026-12-27T01:04:30.000Z"); // 09:04 CST
    expect(cronExpressionMatches(date, "*/2 * * * *", timeZone)).toBe(true);
    expect(cronExpressionMatches(date, "*/5 * * * *", timeZone)).toBe(false);
    expect(cronExpressionMatches(date, "* * * * *", timeZone)).toBe(true);
  });

  it("matches day-of-week using Shanghai local date", () => {
    // 2026-12-28 is Monday in Shanghai; 2026-12-27T21:05Z = 2026-12-28 05:05 CST
    const monday = new Date("2026-12-27T21:05:00.000Z");
    expect(cronExpressionMatches(monday, "5 5 * * 1", timeZone)).toBe(true);
    expect(cronExpressionMatches(monday, "5 5 * * 2", timeZone)).toBe(false);
  });

  it("finds latest scheduled minute within lookback grace window", () => {
    const now = new Date("2026-12-27T01:03:40.000Z"); // 09:03:40 CST
    const latest = findLatestCronMatch(now, "0 9 * * *", timeZone, 15);
    expect(latest?.toISOString()).toBe("2026-12-27T01:00:00.000Z");
    expect(findLatestCronMatch(now, "30 7 * * *", timeZone, 15)).toBeNull();
  });

  it("returns current minute when schedule matches now", () => {
    const now = new Date("2026-12-27T01:03:40.000Z");
    const latest = findLatestCronMatch(now, "* * * * *", timeZone, 15);
    expect(latest?.toISOString()).toBe("2026-12-27T01:03:00.000Z");
  });
});
