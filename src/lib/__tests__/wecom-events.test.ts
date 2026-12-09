import { describe, expect, it } from "vitest";
import {
  WECOM_EVENT_BY_KEY,
  WECOM_EVENTS,
  getWecomEventAllowedTargets,
  getWecomEventDefinition,
} from "@/lib/wecom-events";

describe("wecom events registry", () => {
  it("事件 key 唯一且可按 key 查询", () => {
    const keys = WECOM_EVENTS.map((event) => event.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(getWecomEventDefinition("ba.certificate.expiry")?.category).toBe("ba");
    expect(getWecomEventDefinition("support.handoff")?.category).toBe("support");
    expect(getWecomEventDefinition("cron.failure")?.critical).toBe(true);
    expect(getWecomEventDefinition("unknown.event")).toBeNull();
  });

  it("默认目标包含 main，且允许目标不会越过默认目标", () => {
    for (const event of WECOM_EVENTS) {
      const allowed = getWecomEventAllowedTargets(event);
      expect(event.defaultTargets).toContain("main");
      expect(allowed.length).toBeGreaterThan(0);
      for (const target of allowed) {
        expect(["main", "ops", "jobs"]).toContain(target);
      }
    }
  });

  it("critical 事件包含审批、系统记录与 BA 扫描失败", () => {
    expect(WECOM_EVENT_BY_KEY["approval.requested"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["cron.failure"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["audit.high_risk"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.scan_failed"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.expiry"].critical).toBeUndefined();
  });
});
