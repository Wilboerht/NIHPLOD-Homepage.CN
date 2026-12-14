// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { UserProfileCard } from "../UserProfileCard";

const baseProps = {
  user: {
    id: "user-1234567890",
    phone: "138****8000",
    phoneVerified: false,
    nickname: "测试用户",
    avatar: null,
    status: "ACTIVE",
    membershipLevel: "GOLD",
    accountDeletion: null,
  },
  canRevealPhone: true,
  revealedPhone: "",
  phoneRevealed: false,
  revealingPhone: false,
  phoneRevealRemaining: 270,
  onRevealPhone: vi.fn(),
  onHidePhone: vi.fn(),
  onCopyId: vi.fn(),
  onCopyPhone: vi.fn(),
  actions: <button type="button">调整积分</button>,
  navigation: <nav aria-label="用户详情分区导航">分区导航</nav>,
};

describe("UserProfileCard", () => {
  it("手机号和 ID 使用统一行结构与字段标签，正常状态不额外占用徽章位", () => {
    render(<UserProfileCard {...baseProps} />);

    expect(screen.getByText("测试用户")).toBeInTheDocument();
    expect(screen.getByText("手机号")).toBeInTheDocument();
    expect(screen.getByText("用户 ID")).toBeInTheDocument();
    expect(screen.getByText("138****8000")).toBeInTheDocument();
    expect(screen.getByText("未验证")).toBeInTheDocument();
    expect(screen.getByText("金卡会员")).toBeInTheDocument();
    expect(screen.queryByText("正常")).not.toBeInTheDocument();
    expect(screen.getByLabelText("显示完整号码")).toBeInTheDocument();
    expect(screen.queryByLabelText("复制手机号")).not.toBeInTheDocument();
    expect(screen.getByLabelText("复制用户 ID")).toBeInTheDocument();
    expect(screen.getByText("调整积分")).toBeInTheDocument();
    expect(screen.getByLabelText("用户详情分区导航")).toBeInTheDocument();
  });

  it("显示完整手机号后按分组格式展示，点击号码或复制按钮均可复制", () => {
    const onCopyPhone = vi.fn();
    render(
      <UserProfileCard
        {...baseProps}
        phoneRevealed
        revealedPhone="13800008000"
        phoneRevealRemaining={125}
        onCopyPhone={onCopyPhone}
      />
    );

    expect(screen.getByText("138 0000 8000")).toBeInTheDocument();
    expect(screen.getByText("2:05")).toBeInTheDocument();
    expect(screen.queryByLabelText("显示完整号码")).not.toBeInTheDocument();
    expect(screen.getByLabelText("隐藏完整号码")).toBeInTheDocument();

    fireEvent.click(screen.getByText("138 0000 8000"));
    expect(onCopyPhone).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText("复制手机号"));
    expect(onCopyPhone).toHaveBeenCalledTimes(2);
  });

  it("未脱敏的完整手机号同样按 3-4-4 分组展示", () => {
    render(
      <UserProfileCard
        {...baseProps}
        user={{ ...baseProps.user, phone: "13800008000", phoneVerified: true }}
      />
    );

    expect(screen.getByText("138 0000 8000")).toBeInTheDocument();
    expect(screen.getByText("已验证")).toBeInTheDocument();
  });

  it("展示名称下方的关键上下文摘要", () => {
    render(
      <UserProfileCard {...baseProps} summary="注册 3 个月 · 累计消费 ¥8,481 · 最近登录 12/12" />
    );

    expect(screen.getByText(/累计消费 ¥8,481/)).toBeInTheDocument();
  });

  it("非正常状态展示状态徽章", () => {
    render(
      <UserProfileCard
        {...baseProps}
        user={{ ...baseProps.user, status: "SUSPENDED", membershipLevel: null }}
      />
    );

    expect(screen.getByText("冻结")).toBeInTheDocument();
    expect(screen.queryByText("金卡会员")).not.toBeInTheDocument();
  });
});
