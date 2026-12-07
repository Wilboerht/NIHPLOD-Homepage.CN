// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AdminHubTabs } from "@/components/admin/AdminHubTabs";

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/subsites/ba/certificates",
}));

vi.mock("@/hooks/useAdminPermissions", () => ({
  useAdminPermissions: () => ({
    permissions: new Set(["ba:access", "ba:certificates:read"]),
    loading: false,
  }),
}));

describe("AdminHubTabs", () => {
  it("嵌套路由只高亮最具体的页签", () => {
    render(<AdminHubTabs section="ba" />);

    expect(screen.getByRole("link", { name: "证书管理" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "平台概览" })).not.toHaveAttribute("aria-current");
  });

  it("仅在横向溢出时显示滚动提示，并在滚动后切换方向", async () => {
    render(<AdminHubTabs section="ba" />);
    expect(screen.queryByTestId("admin-hub-tabs-fade-right")).not.toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "BA 平台分区" });
    Object.defineProperty(nav, "scrollWidth", { configurable: true, value: 400 });
    Object.defineProperty(nav, "clientWidth", { configurable: true, value: 200 });
    Object.defineProperty(nav, "scrollLeft", {
      configurable: true,
      writable: true,
      value: 0,
    });

    fireEvent(window, new Event("resize"));

    await waitFor(() =>
      expect(screen.getByTestId("admin-hub-tabs-fade-right")).toBeInTheDocument()
    );
    expect(screen.queryByTestId("admin-hub-tabs-fade-left")).not.toBeInTheDocument();

    nav.scrollLeft = 200;
    fireEvent.scroll(nav);

    await waitFor(() =>
      expect(screen.queryByTestId("admin-hub-tabs-fade-right")).not.toBeInTheDocument()
    );
    expect(screen.getByTestId("admin-hub-tabs-fade-left")).toBeInTheDocument();
  });
});
