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
    expect(getWecomEventDefinition("system.alert_activated")?.critical).toBe(true);
    expect(getWecomEventDefinition("system.alert_resolved")?.category).toBe("system");
    expect(getWecomEventDefinition("unknown.event")).toBeNull();
  });

  it("默认目标按业务分组，综合群覆盖留言/举报/BA 证书全流程/审批/两类日报/新邮件", () => {
    for (const event of WECOM_EVENTS) {
      const allowed = getWecomEventAllowedTargets(event);
      expect(allowed.length).toBeGreaterThan(0);
      for (const target of allowed) {
        expect(["main", "ops", "jobs", "alerts"]).toContain(target);
      }
      if (
        event.category === "system" ||
        (event.category === "audit" && event.key !== "audit.daily_digest")
      ) {
        expect(event.defaultTargets).not.toContain("main");
        expect(allowed).not.toContain("main");
      }
    }

    expect(WECOM_EVENT_BY_KEY["contact.message"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["ba.complaint"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.pending_review"].defaultTargets).toEqual(["main"]);
    expect(
      getWecomEventAllowedTargets(WECOM_EVENT_BY_KEY["ba.certificate.pending_review"])
    ).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.issued"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.activated"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.expiry"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["spent.application"].defaultTargets).toEqual(["ops"]);
    expect(WECOM_EVENT_BY_KEY["redemption.created"].defaultTargets).toEqual(["ops"]);
    expect(WECOM_EVENT_BY_KEY["support.handoff"].defaultTargets).toEqual(["ops"]);
    expect(WECOM_EVENT_BY_KEY["ops.daily_digest"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["job.application"].defaultTargets).toEqual(["jobs"]);
    expect(WECOM_EVENT_BY_KEY["job.pending_reminder"].defaultTargets).toEqual(["jobs"]);
    expect(WECOM_EVENT_BY_KEY["email.received"].defaultTargets).toEqual(["main", "ops"]);
    expect(WECOM_EVENT_BY_KEY["cron.failure"].defaultTargets).toEqual(["alerts"]);
    expect(WECOM_EVENT_BY_KEY["audit.high_risk"].defaultTargets).toEqual(["alerts"]);
    expect(WECOM_EVENT_BY_KEY["audit.daily_digest"].defaultTargets).toEqual(["main"]);
    expect(getWecomEventAllowedTargets(WECOM_EVENT_BY_KEY["audit.daily_digest"])).toEqual([
      "main",
      "alerts",
    ]);
    expect(WECOM_EVENT_BY_KEY["approval.requested"].defaultTargets).toEqual(["main"]);
  });

  it("critical 事件包含审批、系统记录与 BA 扫描失败", () => {
    expect(WECOM_EVENT_BY_KEY["approval.requested"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["cron.failure"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["audit.high_risk"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.scan_failed"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.expiry"].critical).toBeUndefined();
  });
});
