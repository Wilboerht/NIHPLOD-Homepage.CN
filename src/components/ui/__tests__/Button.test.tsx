// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";

describe("Button", () => {
  it("asChild 将按钮样式合并到子元素，不产生嵌套 button", () => {
    render(
      <Button asChild variant="outline" size="sm" leftIcon={<span data-testid="icon" />}>
        <a href="/admin/jobs">新增职位</a>
      </Button>
    );

    const link = screen.getByRole("link", { name: "新增职位" });
    expect(link).toHaveAttribute("href", "/admin/jobs");
    expect(link.className).toContain("rounded-control");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("icon")).toBeInTheDocument();
  });

  it("默认渲染原生 button", () => {
    render(<Button>保存</Button>);

    const button = screen.getByRole("button", { name: "保存" });
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
  });
});
