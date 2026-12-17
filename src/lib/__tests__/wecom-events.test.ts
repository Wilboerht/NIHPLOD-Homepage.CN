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
    ).toEqual(["main"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.issued"].defaultTargets).toEqual(["main"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.activated"].defaultTargets).toEqual(["main"]);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.expiry"].defaultTargets).toEqual(["main"]);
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

  it("BA 打假举报与主站留言同目标，BA 证书与死信告警不允许运营群", () => {
    const baEvents = WECOM_EVENTS.filter((event) => event.category === "ba");
    expect(baEvents.length).toBeGreaterThan(0);
    expect(getWecomEventAllowedTargets(WECOM_EVENT_BY_KEY["ba.complaint"])).toEqual([
      "main",
      "ops",
    ]);
    for (const event of baEvents) {
      if (event.key === "ba.complaint") continue;
      expect(event.defaultTargets).not.toContain("ops");
      expect(getWecomEventAllowedTargets(event)).not.toContain("ops");
    }
  });

  it("各群各司其职：运营群只接收业务/运营/客服/邮件类，招聘群只接收招聘类", () => {
    const opsAllowed = WECOM_EVENTS.filter((event) =>
      getWecomEventAllowedTargets(event).includes("ops")
    );
    expect(opsAllowed.length).toBeGreaterThan(0);
    for (const event of opsAllowed) {
      if (event.category === "ba") {
        expect(event.key).toBe("ba.complaint");
        continue;
      }
      expect(["business", "ops", "support", "email"]).toContain(event.category);
      expect(event.key).not.toMatch(/^(job\.|approval\.|system\.|audit\.)/);
    }

    const jobsAllowed = WECOM_EVENTS.filter((event) =>
      getWecomEventAllowedTargets(event).includes("jobs")
    );
    expect(jobsAllowed.map((event) => event.key).sort()).toEqual([
      "job.application",
      "job.pending_reminder",
    ]);

    for (const event of WECOM_EVENTS) {
      if (event.category === "approval") {
        expect(getWecomEventAllowedTargets(event)).not.toContain("ops");
        expect(getWecomEventAllowedTargets(event)).not.toContain("jobs");
      }
      if (event.category === "ba" && event.key !== "ba.complaint") {
        expect(getWecomEventAllowedTargets(event)).not.toContain("ops");
        expect(getWecomEventAllowedTargets(event)).not.toContain("jobs");
      }
    }

    for (const key of [
      "advisor.health",
      "advisor.auth_failed",
      "advisor.product_sync_failed",
      "ba.certificate.scan_failed",
      "ba.complaint.dead_letter",
      "ba.complaint.dead_letter_scan_failed",
    ] as const) {
      expect(getWecomEventAllowedTargets(WECOM_EVENT_BY_KEY[key])).toEqual(["alerts"]);
    }
  });

  it("critical 事件包含审批、系统记录与 BA 扫描失败", () => {
    expect(WECOM_EVENT_BY_KEY["approval.requested"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["cron.failure"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["audit.high_risk"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.scan_failed"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.complaint.dead_letter_scan_failed"].critical).toBe(true);
    expect(WECOM_EVENT_BY_KEY["ba.certificate.expiry"].critical).toBeUndefined();
  });
});
