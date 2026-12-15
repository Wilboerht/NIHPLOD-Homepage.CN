import { describe, expect, it } from "vitest";
import { getVisibleNavGroups, isNavItemActive } from "@/config/admin-nav";

describe("admin-nav", () => {
  it("审计域入口各保留自身链接，告警历史不被改写到审计日志", () => {
    const groups = getVisibleNavGroups(["audit:read"]);
    const items = groups.flatMap((group) => group.items);
    const audit = items.find((item) => item.title === "审计中心");
    const alerts = items.find((item) => item.title === "告警历史");

    expect(audit?.href).toBe("/admin/audit-logs");
    expect(alerts?.href).toBe("/admin/alerts");
    expect(audit && isNavItemActive(audit, "/admin/audit-logs")).toBe(true);
    expect(alerts && isNavItemActive(alerts, "/admin/audit-logs")).toBe(false);
  });

  it("只有域内其他页签权限时入口回退到可访问页签", () => {
    const groups = getVisibleNavGroups(["audit:retention:read"]);
    const items = groups.flatMap((group) => group.items);
    const audit = items.find((item) => item.title === "审计中心");

    expect(audit?.href).toBe("/admin/audit-retention");
  });
});
