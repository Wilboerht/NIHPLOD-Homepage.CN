import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  wecomRouteOverride: {
    findMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { WECOM_EVENT_BY_KEY } from "@/lib/wecom-events";
import {
  buildWecomRoutingMatrix,
  invalidateWecomRoutingCache,
  resolveEventTargetState,
  resolveWecomEventTargets,
} from "@/lib/wecom-routing";

const BOSS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=boss";
const OPS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=ops";
const ALERTS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=alerts";

function stubTargets(boss = BOSS, ops = OPS, alerts = ALERTS) {
  vi.stubEnv("WECOM_BOT_WEBHOOK", boss);
  vi.stubEnv("WECOM_OPS_WEBHOOK", ops);
  vi.stubEnv("WECOM_JOBS_WEBHOOK", "");
  vi.stubEnv("WECOM_ALERTS_WEBHOOK", alerts);
}

describe("wecom routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateWecomRoutingCache();
    stubTargets();
    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("默认按事件默认目标计算，未配置目标标记为不可用", () => {
    const event = WECOM_EVENT_BY_KEY["contact.message"];
    const main = resolveEventTargetState(event, "main", undefined);
    const ops = resolveEventTargetState(event, "ops", undefined);
    const jobs = resolveEventTargetState(event, "jobs", undefined);

    expect(main).toMatchObject({ enabled: true, configured: true, source: "default" });
    expect(ops).toMatchObject({ enabled: true, configured: true, source: "default" });
    expect(jobs).toMatchObject({ allowed: false, enabled: false });
  });

  it("普通目标可被覆盖关闭", () => {
    const event = WECOM_EVENT_BY_KEY["contact.message"];
    const state = resolveEventTargetState(event, "ops", {
      eventKey: event.key,
      target: "ops",
      enabled: false,
      mutedUntil: null,
    });
    expect(state).toMatchObject({ enabled: false, source: "override" });
  });

  it("critical main 的永久关闭被忽略", () => {
    const event = WECOM_EVENT_BY_KEY["approval.requested"];
    const state = resolveEventTargetState(event, "main", {
      eventKey: event.key,
      target: "main",
      enabled: false,
      mutedUntil: null,
    });
    expect(state).toMatchObject({ enabled: true, source: "default" });
  });

  it("critical main 支持未到期临时静音，过期后恢复默认", () => {
    const event = WECOM_EVENT_BY_KEY["approval.requested"];
    const now = new Date("2026-12-09T10:00:00Z");
    const muted = resolveEventTargetState(
      event,
      "main",
      {
        eventKey: event.key,
        target: "main",
        enabled: false,
        mutedUntil: new Date("2026-12-09T11:00:00Z"),
      },
      now
    );
    expect(muted).toMatchObject({ enabled: false, source: "muted" });

    const expired = resolveEventTargetState(
      event,
      "main",
      {
        eventKey: event.key,
        target: "main",
        enabled: false,
        mutedUntil: new Date("2026-12-09T09:00:00Z"),
      },
      now
    );
    expect(expired).toMatchObject({ enabled: true, source: "default" });
  });

  it("系统告警只投递技术告警群", async () => {
    const resolution = await resolveWecomEventTargets("cron.failure", "admin");
    expect(resolution.targets.map((target) => target.id)).toEqual(["alerts"]);
    expect(resolution.suppressed).toBe(false);
    expect(resolution.unconfiguredTargets).toEqual([]);
  });

  it("技术告警群未配置时标记 unconfiguredTargets 而不是回到综合管理群", async () => {
    stubTargets(BOSS, OPS, "");
    const resolution = await resolveWecomEventTargets("cron.failure", "admin");
    expect(resolution.targets).toEqual([]);
    expect(resolution.suppressed).toBe(false);
    expect(resolution.unconfiguredTargets).toEqual(["alerts"]);
  });

  it("审计日报默认投递综合管理群", async () => {
    const resolution = await resolveWecomEventTargets("audit.daily_digest", "admin");
    expect(resolution.targets.map((target) => target.id)).toEqual(["main"]);
    expect(resolution.suppressed).toBe(false);
  });

  it("BA 打假举报与主站留言同目标，投递综合管理群与运营群", async () => {
    const resolution = await resolveWecomEventTargets("ba.complaint", "ops");
    expect(resolution.targets.map((target) => target.id)).toEqual(["main", "ops"]);
    expect(resolution.suppressed).toBe(false);
  });

  it("BA 证书与死信告警默认只投递综合管理群/技术告警群，不投递运营群", async () => {
    for (const key of [
      "ba.certificate.pending_review",
      "ba.certificate.issued",
      "ba.certificate.activated",
      "ba.certificate.expiry",
    ] as const) {
      const resolution = await resolveWecomEventTargets(key, "ops");
      expect(resolution.targets.map((target) => target.id)).toEqual(["main"]);
      expect(resolution.suppressed).toBe(false);
    }
    for (const key of [
      "ba.certificate.scan_failed",
      "ba.complaint.dead_letter",
      "ba.complaint.dead_letter_scan_failed",
    ] as const) {
      const resolution = await resolveWecomEventTargets(key, "admin");
      expect(resolution.targets.map((target) => target.id)).toEqual(["alerts"]);
      expect(resolution.suppressed).toBe(false);
    }
  });

  it("历史 BA 证书路由覆盖开启运营群会被忽略", async () => {
    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([
      { eventKey: "ba.certificate.issued", target: "ops", enabled: true, mutedUntil: null },
    ]);
    const resolution = await resolveWecomEventTargets("ba.certificate.issued", "ops");
    expect(resolution.targets.map((target) => target.id)).toEqual(["main"]);
  });

  it("矩阵和解析结果保持一致", async () => {
    const matrix = buildWecomRoutingMatrix([
      {
        eventKey: "contact.message",
        target: "ops",
        enabled: false,
        mutedUntil: null,
      },
    ]);
    const contact = matrix.find((event) => event.key === "contact.message");
    expect(contact?.targets.find((target) => target.target === "ops")?.enabled).toBe(false);

    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([
      { eventKey: "contact.message", target: "ops", enabled: false, mutedUntil: null },
    ]);
    const resolution = await resolveWecomEventTargets("contact.message", "contact");
    expect(resolution.targets.map((target) => target.id)).toEqual(["main"]);
    expect(resolution.suppressed).toBe(false);
  });

  it("非 critical 事件全部目标关闭时返回 suppressed", async () => {
    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([
      { eventKey: "contact.message", target: "main", enabled: false, mutedUntil: null },
      { eventKey: "contact.message", target: "ops", enabled: false, mutedUntil: null },
    ]);

    const resolution = await resolveWecomEventTargets("contact.message", "contact");
    expect(resolution.suppressed).toBe(true);
    expect(resolution.targets).toEqual([]);
  });

  it("critical main 临时静音到未来时 suppressed", async () => {
    prismaMock.wecomRouteOverride.findMany.mockResolvedValue([
      {
        eventKey: "approval.requested",
        target: "main",
        enabled: false,
        mutedUntil: new Date(Date.now() + 60 * 60 * 1000),
      },
    ]);

    const resolution = await resolveWecomEventTargets("approval.requested", "admin");
    expect(resolution.suppressed).toBe(true);
    expect(resolution.targets).toEqual([]);
  });

  it("未知事件按 type 旧规则兜底", async () => {
    const resolution = await resolveWecomEventTargets(undefined, "contact");
    expect(resolution.targets.map((target) => target.id)).toEqual(["main", "ops"]);
  });
});
