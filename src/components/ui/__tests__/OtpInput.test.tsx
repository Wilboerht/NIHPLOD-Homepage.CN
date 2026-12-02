// @vitest-environment jsdom

import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { OtpInput, type OtpInputHandle } from "@/components/ui/OtpInput";

function getInput() {
  return screen.getByRole("textbox", { name: "6 位验证码" });
}

describe("OtpInput", () => {
  it("过滤非数字输入并回调", () => {
    const onChange = vi.fn();
    render(<OtpInput value="" onChange={onChange} />);

    fireEvent.change(getInput(), { target: { value: "12a3 45" } });

    expect(onChange).toHaveBeenCalledWith("12345");
  });

  it("填满 6 位后触发 onComplete", () => {
    const onChange = vi.fn();
    const onComplete = vi.fn();
    const { rerender } = render(
      <OtpInput value="12345" onChange={onChange} onComplete={onComplete} />
    );

    fireEvent.change(getInput(), { target: { value: "123456" } });

    expect(onChange).toHaveBeenCalledWith("123456");
    expect(onComplete).toHaveBeenCalledWith("123456");

    rerender(<OtpInput value="123456" onChange={onChange} onComplete={onComplete} />);
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();
  });

  it("错误状态对屏幕阅读器播报", () => {
    render(<OtpInput value="123456" onChange={() => undefined} status="error" />);

    expect(screen.getByText("验证码错误")).toBeInTheDocument();
    expect(getInput()).toHaveAttribute("aria-invalid", "true");
  });

  it("暴露 focus/blur 方法", () => {
    const ref = createRef<OtpInputHandle>();
    render(<OtpInput ref={ref} value="" onChange={() => undefined} />);

    act(() => ref.current?.focus());
    expect(getInput()).toHaveFocus();
    act(() => ref.current?.blur());
    expect(getInput()).not.toHaveFocus();
  });

  it("禁用时不可输入", () => {
    const onChange = vi.fn();
    render(<OtpInput value="" onChange={onChange} disabled />);

    expect(getInput()).toBeDisabled();
  });
});
