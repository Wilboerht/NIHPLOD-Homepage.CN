// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AdminSearchInput } from "@/components/admin/AdminSearchInput";

describe("AdminSearchInput", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("输入停止后按防抖时间提交", () => {
    const onCommit = vi.fn();
    render(
      <AdminSearchInput value="" onCommit={onCommit} ariaLabel="搜索关键词" debounceMs={300} />
    );

    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), {
      target: { value: "张三" },
    });
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(onCommit).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onCommit).toHaveBeenCalledWith("张三");
  });

  it("Enter 立即提交并去除首尾空格", () => {
    const onCommit = vi.fn();
    render(<AdminSearchInput value="" onCommit={onCommit} ariaLabel="搜索关键词" />);

    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.change(input, { target: { value: "  李四  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onCommit).toHaveBeenCalledWith("李四");
  });

  it("清除按钮立即提交空值", () => {
    const onCommit = vi.fn();
    render(<AdminSearchInput value="" onCommit={onCommit} ariaLabel="搜索关键词" />);

    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), {
      target: { value: "王五" },
    });
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));

    expect(onCommit).toHaveBeenCalledWith("");
  });

  it("外部 value 变化时同步输入框（浏览器前进/后退）", () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <AdminSearchInput value="旧值" onCommit={onCommit} ariaLabel="搜索关键词" />
    );

    expect(screen.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("旧值");

    rerender(<AdminSearchInput value="新值" onCommit={onCommit} ariaLabel="搜索关键词" />);
    expect(screen.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("新值");
  });
});
