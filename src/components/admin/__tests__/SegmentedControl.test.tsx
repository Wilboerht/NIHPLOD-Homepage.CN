// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SegmentedControl } from "@/components/admin/SegmentedControl";

const options = [
  { value: "all", label: "全部", count: 12 },
  { value: "pending", label: "待处理", count: 3 },
  { value: "done", label: "已完成" },
];

describe("SegmentedControl", () => {
  it("渲染可访问的分段组并标记选中项", () => {
    render(
      <SegmentedControl
        ariaLabel="按状态筛选"
        options={options}
        value="pending"
        onChange={() => undefined}
      />
    );

    expect(screen.getByRole("group", { name: "按状态筛选" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /待处理/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /全部/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("12")).toBeInTheDocument();
  });

  it("点击选项触发 onChange", () => {
    const onChange = vi.fn();
    render(
      <SegmentedControl
        ariaLabel="按状态筛选"
        options={options}
        value="pending"
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "已完成" }));
    expect(onChange).toHaveBeenCalledWith("done");
  });

  it("支持禁用选项", () => {
    render(
      <SegmentedControl
        ariaLabel="按状态筛选"
        options={[{ value: "all", label: "全部", disabled: true }]}
        value="all"
        onChange={() => undefined}
      />
    );

    expect(screen.getByRole("button", { name: "全部" })).toBeDisabled();
  });
});
