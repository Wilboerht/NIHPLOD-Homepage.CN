// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/api-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-client")>("@/lib/api-client");
  return { ...actual, apiPost: vi.fn() };
});

import LoginPage from "../page";
import { apiPost, ApiError } from "@/lib/api-client";

const mockApiPost = apiPost as unknown as ReturnType<typeof vi.fn>;

function fillCredentials() {
  fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
    target: { value: "admin@example.com" },
  });
  fireEvent.change(screen.getByPlaceholderText("请输入密码"), {
    target: { value: "password-123" },
  });
}

describe("管理端登录页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("密码通过后展示 OTP 格子，填满 6 位自动提交", async () => {
    mockApiPost
      .mockRejectedValueOnce(new ApiError("TOTP_REQUIRED", "请输入动态验证码", 401))
      .mockResolvedValueOnce({});
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByText("二次验证")).toBeInTheDocument();
    const otpInput = screen.getByRole("textbox", { name: "6 位动态验证码" });

    fireEvent.change(otpInput, { target: { value: "123456" } });

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenLastCalledWith("/api/admin/login", {
        email: "admin@example.com",
        password: "password-123",
        totpCode: "123456",
      });
    });
    expect(await screen.findByText("登录成功")).toBeInTheDocument();
  });

  it("密码通过后进入独立的二次验证步骤，可返回上一步且保留账号", async () => {
    mockApiPost.mockRejectedValueOnce(new ApiError("TOTP_REQUIRED", "请输入动态验证码", 401));
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await screen.findByText("二次验证");

    expect(screen.queryByPlaceholderText("name@example.com")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "验证并登录" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回上一步" }));

    const emailInput = await screen.findByPlaceholderText("name@example.com");
    expect(emailInput).toHaveValue("admin@example.com");
    expect(screen.queryByRole("button", { name: "验证并登录" })).not.toBeInTheDocument();
  });

  it("强制改密时收集新密码并随登录请求提交", async () => {
    mockApiPost
      .mockRejectedValueOnce(
        new ApiError("PASSWORD_CHANGE_REQUIRED", "必须先修改初始密码", 428, undefined, {
          passwordChangeRequired: true,
        })
      )
      .mockResolvedValueOnce({ passwordChanged: true });
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    const newPasswordInput = await screen.findByPlaceholderText("请输入新密码");
    fireEvent.change(newPasswordInput, { target: { value: "NewPassw0rd1" } });
    fireEvent.change(screen.getByPlaceholderText("请再次输入新密码"), {
      target: { value: "NewPassw0rd1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "修改密码并继续" }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenLastCalledWith("/api/admin/login", {
        email: "admin@example.com",
        password: "password-123",
        newPassword: "NewPassw0rd1",
      });
    });
    expect(await screen.findByText("登录成功")).toBeInTheDocument();
  });

  it("强制改密后进入二次验证时沿用初始密码并继续携带新密码", async () => {
    mockApiPost
      .mockRejectedValueOnce(
        new ApiError("PASSWORD_CHANGE_REQUIRED", "必须先修改初始密码", 428, undefined, {
          passwordChangeRequired: true,
        })
      )
      .mockRejectedValueOnce(
        new ApiError("TOTP_REQUIRED", "请输入动态验证码", 401, undefined, {
          totpRequired: true,
        })
      )
      .mockResolvedValueOnce({ passwordChanged: true });
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    fireEvent.change(await screen.findByPlaceholderText("请输入新密码"), {
      target: { value: "NewPassw0rd1" },
    });
    fireEvent.change(screen.getByPlaceholderText("请再次输入新密码"), {
      target: { value: "NewPassw0rd1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "修改密码并继续" }));

    expect(await screen.findByText("二次验证")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "6 位动态验证码" }), {
      target: { value: "123456" },
    });

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenLastCalledWith("/api/admin/login", {
        email: "admin@example.com",
        password: "password-123",
        newPassword: "NewPassw0rd1",
        totpCode: "123456",
      });
    });
    expect(await screen.findByText("登录成功")).toBeInTheDocument();
  });

  it("强制改密接口返回校验错误时保留初始密码与改密状态", async () => {
    mockApiPost
      .mockRejectedValueOnce(
        new ApiError("PASSWORD_CHANGE_REQUIRED", "必须先修改初始密码", 428, undefined, {
          passwordChangeRequired: true,
        })
      )
      .mockRejectedValueOnce(new ApiError("VALIDATION_ERROR", "新密码过长", 400));
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    fireEvent.change(await screen.findByPlaceholderText("请输入新密码"), {
      target: { value: "NewPassw0rd1" },
    });
    fireEvent.change(screen.getByPlaceholderText("请再次输入新密码"), {
      target: { value: "NewPassw0rd1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "修改密码并继续" }));

    expect(await screen.findByText("新密码过长")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("请输入密码")).toHaveValue("password-123");
    expect(screen.getByPlaceholderText("请输入新密码")).toBeInTheDocument();
  });

  it("可切换备用码输入，并只接受最少 6 位", async () => {
    mockApiPost.mockRejectedValueOnce(new ApiError("TOTP_REQUIRED", "请输入动态验证码", 401));
    render(<LoginPage />);

    fillCredentials();
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await screen.findByText("二次验证");

    fireEvent.click(screen.getByRole("button", { name: "使用备用码 / 恢复码" }));
    const backupInput = screen.getByPlaceholderText("请输入备用码或恢复码");
    expect(backupInput).toBeInTheDocument();

    fireEvent.change(backupInput, {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "验证并登录" }));

    expect(await screen.findByText("请输入备用码或恢复码")).toBeInTheDocument();
    expect(mockApiPost).toHaveBeenCalledTimes(1);
  });
});
