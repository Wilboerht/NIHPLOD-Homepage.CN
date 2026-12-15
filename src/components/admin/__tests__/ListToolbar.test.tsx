// @vitest-environment jsdom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ListToolbar } from "@/components/admin/ListToolbar";

describe("ListToolbar", () => {
  it("常驻筛选与操作区同行渲染，高级筛选默认收起", () => {
    render(
      <ListToolbar
        actions={<button type="button">全部</button>}
        advanced={<input aria-label="高级输入" />}
        advancedCount={2}
      >
        <input aria-label="搜索" />
      </ListToolbar>
    );

    expect(screen.getByLabelText("搜索")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全部" })).toBeInTheDocument();
    expect(screen.queryByLabelText("高级输入")).toBeNull();

    const toggle = screen.getByRole("button", { name: /高级筛选/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("2");

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("高级输入")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /收起高级筛选/ })).toBeInTheDocument();
  });

  it("不再额外渲染全局清除筛选按钮（由各控件自带的清空/全部项承担）", () => {
    const onClear = vi.fn();
    render(
      <ListToolbar activeCount={1} onClear={onClear}>
        <input aria-label="搜索" />
      </ListToolbar>
    );

    expect(screen.queryByRole("button", { name: /清除筛选/ })).toBeNull();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("没有有效筛选时同样不渲染清除入口", () => {
    render(
      <ListToolbar activeCount={0} onClear={vi.fn()}>
        <input aria-label="搜索" />
      </ListToolbar>
    );

    expect(screen.queryByRole("button", { name: /清除筛选/ })).toBeNull();
  });
});
