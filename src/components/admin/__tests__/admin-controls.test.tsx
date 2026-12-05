// @vitest-environment jsdom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MultiSelect } from "@/components/admin/MultiSelect";
import { SearchableSelect } from "@/components/admin/SearchableSelect";
import { InlineSelect } from "@/components/admin/InlineSelect";
import { ActivityCalendar } from "@/components/admin/charts/ActivityCalendar";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

describe("管理端交互控件", () => {
  it("SearchableSelect 支持搜索、方向键与回车选择", async () => {
    const onChange = vi.fn();
    render(
      <SearchableSelect
        label="会员等级"
        options={[
          { value: "REGULAR", label: "普通会员" },
          { value: "SILVER", label: "银卡会员" },
        ]}
        value=""
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /会员等级/ }));
    const input = await screen.findByRole("combobox", { name: "搜索会员等级" });
    fireEvent.change(input, { target: { value: "银" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("SILVER");
  });

  it("MultiSelect 支持选择、全选与锁定项", async () => {
    const onChange = vi.fn();
    render(
      <MultiSelect
        label="显示列"
        options={[
          { value: "name", label: "名称", locked: true },
          { value: "status", label: "状态" },
        ]}
        value={["name"]}
        onChange={onChange}
        placeholder="全部列"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /显示列/ }));
    const option = await screen.findByRole("option", { name: /状态/ });
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith(["name", "status"]);
    const listbox = screen.getByRole("listbox", { name: "显示列" });
    const locked = within(listbox).getByRole("option", { name: /名称/ });
    fireEvent.click(locked);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("InlineSelect 选择后回调，pending 时禁用", async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <InlineSelect
        value="pending"
        options={[
          { value: "pending", label: "待处理" },
          { value: "hired", label: "已录用" },
        ]}
        onChange={onChange}
        ariaLabel="更新候选人状态"
      >
        待处理
      </InlineSelect>
    );

    fireEvent.click(screen.getByRole("button", { name: "更新候选人状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "已录用" }));
    expect(onChange).toHaveBeenCalledWith("hired");

    rerender(
      <InlineSelect
        value="pending"
        options={[{ value: "pending", label: "待处理" }]}
        onChange={onChange}
        ariaLabel="更新候选人状态"
        pending
      >
        待处理
      </InlineSelect>
    );
    expect(screen.getByRole("button", { name: "更新候选人状态" })).toBeDisabled();
  });

  it("ActivityCalendar 按指标展示统计并支持切换", () => {
    render(
      <ActivityCalendar
        activity={{
          start: "2026-12-01",
          end: "2026-12-02",
          days: [
            { date: "2026-12-01", users: 1, actions: 2 },
            { date: "2026-12-02", users: 3, actions: 4 },
          ],
          metrics: [
            { key: "users", label: "新增用户", total: 4 },
            { key: "actions", label: "管理操作", total: 6 },
          ],
        }}
      />
    );

    expect(screen.getByRole("button", { name: "新增用户" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const actions = screen.getByRole("button", { name: "管理操作" });
    fireEvent.click(actions);
    expect(actions).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("table")).toHaveTextContent("2026-12-02");
  });
});
