// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LazyMotion, domAnimation } from "framer-motion";
import { Modal } from "@/components/ui/Modal";

afterEach(() => {
  cleanup();
  act(() => {
    document.documentElement.classList.remove("admin-theme");
  });
});

describe("Modal under LazyMotion strict", () => {
  it("使用 m 组件渲染，不触发 strict 模式错误", () => {
    render(
      <LazyMotion features={domAnimation} strict>
        <Modal open onClose={vi.fn()} title="测试弹窗">
          <p>弹窗内容</p>
        </Modal>
      </LazyMotion>
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("弹窗内容")).toBeInTheDocument();
    expect(screen.getByText("测试弹窗")).toBeInTheDocument();
  });

  it("管理端使用 shadcn 风格描边弹窗", () => {
    document.documentElement.classList.add("admin-theme");

    render(
      <LazyMotion features={domAnimation} strict>
        <Modal open onClose={vi.fn()} title="管理弹窗">
          <p>管理弹窗内容</p>
        </Modal>
      </LazyMotion>
    );

    const dialog = screen.getByRole("dialog", { name: "管理弹窗" });
    expect(dialog.className).toContain("ring-1");
    expect(dialog.className).toContain("shadow-hairline");
    expect(dialog.className).not.toContain("shadow-modal");
  });
});
