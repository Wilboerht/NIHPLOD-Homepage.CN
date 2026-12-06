// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { render } from "@testing-library/react";
import { parseDashboardView } from "@/components/admin/dashboard/dashboard-views";
import { DashboardViewTabs } from "@/components/admin/dashboard/DashboardViewTabs";

const routerPush = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

describe("仪表盘视图", () => {
  it("parseDashboardView 默认概览并回退非法值", () => {
    expect(parseDashboardView(undefined)).toBe("overview");
    expect(parseDashboardView("unknown")).toBe("overview");
    expect(parseDashboardView("insights")).toBe("insights");
    expect(parseDashboardView("governance")).toBe("governance");
  });

  it("切换视图写入对应 URL", () => {
    render(<DashboardViewTabs value="overview" />);

    fireEvent.click(screen.getByRole("button", { name: "洞察" }));
    expect(routerPush).toHaveBeenCalledWith("/admin?tab=insights", { scroll: false });

    fireEvent.click(screen.getByRole("button", { name: "治理" }));
    expect(routerPush).toHaveBeenCalledWith("/admin?tab=governance", { scroll: false });
  });
});
