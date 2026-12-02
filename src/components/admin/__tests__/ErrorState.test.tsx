// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";
import { ErrorState, InlineError } from "@/components/admin/ErrorState";

describe("ErrorState", () => {
  it("渲染页面级错误卡片与重试操作", () => {
    render(
      <ErrorState
        description="请稍后重试"
        action={<Button onClick={() => undefined}>重新加载</Button>}
      />
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("加载失败")).toBeInTheDocument();
    expect(screen.getByText("请稍后重试")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
  });
});

describe("InlineError", () => {
  it("渲染错误条并支持重试回调", () => {
    const onRetry = vi.fn();
    render(<InlineError message="加载失败，请重试" onRetry={onRetry} />);

    expect(screen.getByRole("alert")).toHaveTextContent("加载失败，请重试");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
