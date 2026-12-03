// @vitest-environment jsdom

import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { DataTable } from "@/components/admin/DataTable";
import { Input } from "@/components/ui/Input";
import { Pagination } from "@/components/ui/Pagination";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";

describe("管理端字号与高度契约", () => {
  it("Button 使用管理端尺寸变量", () => {
    render(<Button size="lg">保存</Button>);

    const button = screen.getByRole("button", { name: "保存" });
    expect(button.className).toContain("h-[var(--btn-h-lg,3rem)]");
    expect(button.className).toContain("px-[var(--btn-px-lg,1.5rem)]");
    expect(button.className).toContain("tracking-[var(--btn-tracking,0.025em)]");
  });

  it("Input 使用统一控件高度与字号变量", () => {
    render(<Input label="姓名" />);

    const input = screen.getByLabelText("姓名");
    expect(input.className).toContain("h-[var(--control-h,auto)]");
    expect(input.className).toContain("text-[length:var(--control-font-size,inherit)]");
  });

  it("Select / Textarea 跟随统一控件尺寸", () => {
    render(
      <>
        <Select label="角色" options={[{ value: "admin", label: "管理员" }]} />
        <Textarea label="备注" />
      </>
    );

    expect(screen.getByLabelText("角色").className).toContain("h-[var(--control-h,auto)]");
    expect(screen.getByLabelText("备注").className).toContain(
      "min-h-[var(--textarea-min-h,auto)]"
    );
  });

  it("Checkbox 与 Switch 使用紧凑尺寸", () => {
    render(
      <>
        <Checkbox label="同意" />
        <Switch label="启用" />
      </>
    );

    expect(screen.getByRole("checkbox").className).toContain(
      "h-[var(--checkbox-size,18px)]"
    );
    expect(screen.getByRole("switch").className).toContain("h-[18px]");
    expect(screen.getByRole("switch").className).toContain("w-8");
  });

  it("DataTable 表头使用 14px 字号与 40px 高度", () => {
    const { container } = render(
      <DataTable
        columns={[{ key: "name", title: "名称" }]}
        data={[{ id: "1", name: "示例" }]}
        rowKey="id"
      />
    );

    expect(container.querySelector("thead")?.className).toContain("text-sm");
    expect(screen.getByRole("columnheader").className).toContain("h-10");
  });

  it("Pagination 控件统一为 32px", () => {
    render(<Pagination page={2} pageSize={10} total={30} onChange={() => {}} />);

    for (const button of screen.getAllByRole("button", { name: "上一页" })) {
      expect(button.className).toMatch(/(?:sm:)?h-8/);
    }
  });
});
