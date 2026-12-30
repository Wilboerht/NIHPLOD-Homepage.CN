import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAdvisorHumanServiceInfo,
  getAdvisorHumanServiceOpenStart,
} from "@/lib/advisor-service-hours";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("advisor human service hours", () => {
  it("工作日 10:30–18:00 内为服务中", () => {
    const service = getAdvisorHumanServiceInfo(new Date("2026-12-14T02:30:00.000Z"));
    expect(service.open).toBe(true);
    expect(service.label).toBe("工作日 10:30–18:00");
    expect(service.weekday).toBe("周一");
    expect(service.nextOpenLabel).toBe("当前服务中");
  });

  it("工作日开始前、结束时刻和周末均为非服务时间", () => {
    const before = getAdvisorHumanServiceInfo(new Date("2026-12-14T02:29:00.000Z"));
    expect(before.open).toBe(false);
    expect(before.nextOpenLabel).toContain("下个服务时段");

    const end = getAdvisorHumanServiceInfo(new Date("2026-12-14T10:00:00.000Z"));
    expect(end.open).toBe(false);

    const weekend = getAdvisorHumanServiceInfo(new Date("2026-12-12T04:00:00.000Z"));
    expect(weekend.open).toBe(false);
    expect(weekend.weekday).toBe("周六");
  });

  it("法定节假日关闭，调休工作日开放", () => {
    vi.stubEnv("ADVISOR_HUMAN_SERVICE_HOLIDAYS", "2026-10-01");
    const holiday = getAdvisorHumanServiceInfo(new Date("2026-10-01T02:30:00.000Z"));
    expect(holiday.open).toBe(false);

    vi.stubEnv("ADVISOR_HUMAN_SERVICE_WORKDAY_OVERRIDES", "2026-10-03");
    const override = getAdvisorHumanServiceInfo(new Date("2026-10-03T02:30:00.000Z"));
    expect(override.open).toBe(true);
  });

  it("支持环境变量覆盖服务时间", () => {
    vi.stubEnv("ADVISOR_HUMAN_SERVICE_START", "09:00");
    vi.stubEnv("ADVISOR_HUMAN_SERVICE_END", "12:00");
    const service = getAdvisorHumanServiceInfo(new Date("2026-12-14T02:00:00.000Z"));
    expect(service.open).toBe(true);
    expect(service.label).toBe("工作日 09:00–12:00");
  });

  it("返回当天服务开始时刻，周末/节假日返回 null", () => {
    // 周一 10:30（上海）= 02:30Z
    expect(
      getAdvisorHumanServiceOpenStart(new Date("2026-12-14T02:30:00.000Z"))?.toISOString()
    ).toBe("2026-12-14T02:30:00.000Z");
    expect(
      getAdvisorHumanServiceOpenStart(new Date("2026-12-14T09:59:00.000Z"))?.toISOString()
    ).toBe("2026-12-14T02:30:00.000Z");
    expect(getAdvisorHumanServiceOpenStart(new Date("2026-12-12T04:00:00.000Z"))).toBeNull();
    vi.stubEnv("ADVISOR_HUMAN_SERVICE_HOLIDAYS", "2026-12-14");
    expect(getAdvisorHumanServiceOpenStart(new Date("2026-12-14T02:30:00.000Z"))).toBeNull();
  });
});
