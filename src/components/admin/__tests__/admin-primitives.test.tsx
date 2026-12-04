// @vitest-environment jsdom

import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  Alert,
  DescriptionItem,
  DescriptionList,
  PageStack,
  StatusBadge,
  TableCheckbox,
} from "@/components/admin";

describe("admin primitives", () => {
  it("Alert uses tone role and renders title/action", () => {
    render(
      <Alert tone="warning" title="需要处理" action={<button type="button">重试</button>}>
        正文
      </Alert>
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("border-status-warning-line", "bg-status-warning-soft");
    expect(screen.getByText("需要处理")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });

  it("Alert success uses status role", () => {
    render(<Alert tone="success">已完成</Alert>);
    expect(screen.getByRole("status")).toHaveTextContent("已完成");
  });

  it("StatusBadge resolves label and variant from the status registry", () => {
    render(<StatusBadge domain="approval" status="PENDING" />);
    const badge = screen.getByText("待审批");
    expect(badge).toHaveClass("bg-status-warning-soft", "text-status-warning-fg");
  });

  it("StatusBadge supports label override while keeping registry color", () => {
    render(<StatusBadge domain="redemption" status="FULFILLED" label="已发货" />);
    expect(screen.getByText("已发货")).toHaveClass("bg-status-success-soft");
  });

  it("DescriptionList renders semantic label/value pairs", () => {
    render(
      <DescriptionList columns={2}>
        <DescriptionItem label="用户 ID" mono>
          user_1
        </DescriptionItem>
        <DescriptionItem label="手机号">138****0000</DescriptionItem>
      </DescriptionList>
    );
    expect(screen.getByText("用户 ID").tagName).toBe("DT");
    expect(screen.getByText("user_1").tagName).toBe("DD");
    expect(screen.getByText("user_1")).toHaveClass("font-mono");
  });

  it("TableCheckbox exposes accessible label and forwards ref", () => {
    const ref = createRef<HTMLInputElement>();
    render(<TableCheckbox ref={ref} label="全选本页产品" checked onChange={vi.fn()} />);
    expect(screen.getByLabelText("全选本页产品")).toBeChecked();
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
  });

  it("PageStack provides the standard page rhythm", () => {
    const { container } = render(
      <PageStack>
        <div>one</div>
        <div>two</div>
      </PageStack>
    );
    expect(container.firstChild).toHaveClass("flex", "flex-col", "gap-6");
  });
});
