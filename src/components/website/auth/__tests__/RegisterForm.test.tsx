// @vitest-environment jsdom

import type { FormEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RegisterForm, type RegisterFormProps } from "../RegisterForm";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

function createProps(overrides: Partial<RegisterFormProps> = {}): RegisterFormProps {
  return {
    variant: "mobile",
    regName: "",
    regPhone: "",
    regCode: "",
    regPassword: "",
    regConfirmPassword: "",
    showPassword: false,
    regCodeSending: false,
    regCountdown: 0,
    mobileAgreed: false,
    agreementShake: 0,
    loading: false,
    captchaSolving: false,
    onRegNameChange: vi.fn(),
    onRegPhoneChange: vi.fn(),
    onRegCodeChange: vi.fn(),
    onRegPasswordChange: vi.fn(),
    onRegConfirmPasswordChange: vi.fn(),
    onShowPasswordToggle: vi.fn(),
    onMobileAgreedChange: vi.fn(),
    onSubmit: vi.fn((event: FormEvent) => event.preventDefault()),
    onSendRegCode: vi.fn(),
    onSwitchToLogin: vi.fn(),
    ...overrides,
  };
}

describe("移动端分步注册", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("第一步仅收集手机号信息，第二步设置密码并提交", async () => {
    const props = createProps();
    const { rerender } = render(<RegisterForm {...props} />);

    expect(screen.getByRole("button", { name: "下一步" })).not.toBeDisabled();
    expect(screen.getByRole("list", { name: "注册进度" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("确认密码")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    // 未填写手机号/验证码时点击下一步给出内联提示，而不是无反馈
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请填写正确的 11 位手机号");
    expect(screen.queryByPlaceholderText("确认密码")).not.toBeInTheDocument();

    const phoneOnlyProps = createProps({ regPhone: "13800138000" });
    rerender(<RegisterForm {...phoneOnlyProps} />);
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请输入 6 位短信验证码");

    const contactProps = createProps({ regPhone: "13800138000", regCode: "123456" });
    rerender(<RegisterForm {...contactProps} />);
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByText("138****8000")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "手机号" })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("确认密码")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();

    fireEvent.submit(screen.getByRole("button", { name: "立即注册" }).closest("form")!);
    expect(contactProps.onSubmit).toHaveBeenCalledTimes(1);
  });

  it("返回第一步后保留手机号和验证码", () => {
    const props = createProps({ regPhone: "13800138000", regCode: "123456" });
    render(<RegisterForm {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));

    expect(screen.getByDisplayValue("13800138000")).toBeInTheDocument();
    expect(screen.getByDisplayValue("123456")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("确认密码")).not.toBeInTheDocument();
  });

  it("真实发码成功后显示已发送提示", () => {
    render(<RegisterForm {...createProps({ regCountdown: 60 })} />);

    expect(screen.getByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).toBeInTheDocument();
  });

  it("桌面端仍在同一页展示完整注册表单", () => {
    const props = createProps({ variant: "pc" });
    render(<RegisterForm {...props} />);

    expect(screen.getByPlaceholderText("确认密码")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "注册" })).toBeInTheDocument();
    expect(screen.queryByText(/共 2 步/)).not.toBeInTheDocument();
  });
});
