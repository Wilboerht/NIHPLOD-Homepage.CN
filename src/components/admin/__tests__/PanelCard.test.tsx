// @vitest-environment jsdom

import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PanelCard } from "@/components/admin/PanelCard";

describe("PanelCard", () => {
  it("渲染标题、描述、操作区与底部区", () => {
    render(
      <PanelCard
        title="测试面板"
        description="面板描述"
        action={<button type="button">操作</button>}
        footer={<span>底部内容</span>}
      >
        主体内容
      </PanelCard>
    );

    expect(screen.getByRole("heading", { name: "测试面板", level: 2 })).toBeInTheDocument();
    expect(screen.getByText("面板描述")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "操作" })).toBeInTheDocument();
    expect(screen.getByText("底部内容")).toBeInTheDocument();
    expect(screen.getByText("主体内容")).toBeInTheDocument();
  });

  it("支持标题层级与标题 ref", () => {
    const titleRef = createRef<HTMLHeadingElement>();
    render(
      <PanelCard title="三级标题" titleAs="h3" titleRef={titleRef}>
        内容
      </PanelCard>
    );

    expect(screen.getByRole("heading", { name: "三级标题", level: 3 })).toBeInTheDocument();
    expect(titleRef.current?.textContent).toBe("三级标题");
  });

  it("padding=none 时不添加内边距类", () => {
    const { container } = render(
      <PanelCard title="无内边距" padding="none">
        表格内容
      </PanelCard>
    );

    const section = container.querySelector("section");
    expect(section?.className).not.toContain("p-4");
    expect(section?.className).not.toContain("sm:p-5");
  });

  it("tone 使用语义状态 token", () => {
    const { container } = render(
      <PanelCard tone="danger">错误内容</PanelCard>
    );

    const section = container.querySelector("section");
    expect(section?.className).toContain("border-status-danger-line");
    expect(section?.className).toContain("bg-status-danger-soft");
  });
});
