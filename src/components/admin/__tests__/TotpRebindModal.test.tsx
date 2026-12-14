// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const apiPostMock = vi.fn();
const onCloseMock = vi.fn();
const onStatusChangedMock = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiPost: (...args: unknown[]) => apiPostMock(...args),
  getApiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
}));

vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { TotpRebindModal } from "../TotpRebindModal";

const pending = {
  rebindId: "rebind-1",
  qrCode: "data:image/png;base64,qr",
  secret: "NEW-SECRET",
  backupCodes: ["NEW-CODE-1", "NEW-CODE-2"],
  expiresAt: "2026-12-14T18:10:00.000Z",
};

describe("TotpRebindModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPostMock.mockImplementation((url: string) => {
      if (url.endsWith("/start")) return Promise.resolve(pending);
      return Promise.resolve({});
    });
  });

  it("先验证当前身份，再展示新二维码与备用码", async () => {
    render(<TotpRebindModal open onClose={onCloseMock} onStatusChanged={onStatusChangedMock} />);

    fireEvent.change(screen.getByLabelText(/当前密码/), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText(/当前验证码 \/ 备用码/), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成新验证器" }));

    await waitFor(() => {
      expect(screen.getByText("1. 扫描新的二维码")).toBeInTheDocument();
    });
    expect(apiPostMock).toHaveBeenCalledWith("/api/admin/totp/rebind/start", {
      password: "current-password",
      totpCode: "123456",
    });
    expect(screen.getByText("NEW-CODE-1")).toBeInTheDocument();
    expect(screen.getByText("NEW-CODE-2")).toBeInTheDocument();
    expect(onStatusChangedMock).toHaveBeenCalled();
  });

  it("必须保存备用码并输入新验证码后才能确认更换", async () => {
    render(<TotpRebindModal open onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText(/当前密码/), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText(/当前验证码 \/ 备用码/), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成新验证器" }));
    await waitFor(() => expect(screen.getByText("1. 扫描新的二维码")).toBeInTheDocument());

    const confirmButton = screen.getByRole("button", { name: "确认更换" });
    expect(confirmButton).toBeDisabled();

    fireEvent.click(screen.getByLabelText("我已安全保存新备用码"));
    fireEvent.change(screen.getByLabelText(/新验证器验证码/), {
      target: { value: "654321" },
    });
    expect(confirmButton).not.toBeDisabled();
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/api/admin/totp/rebind/verify", {
        rebindId: "rebind-1",
        code: "654321",
      });
    });
    expect(onCloseMock).toHaveBeenCalled();
  });

  it("开始后取消会清理服务端 pending", async () => {
    render(<TotpRebindModal open onClose={onCloseMock} />);

    fireEvent.change(screen.getByLabelText(/当前密码/), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText(/当前验证码 \/ 备用码/), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成新验证器" }));
    await waitFor(() => expect(screen.getByText("1. 扫描新的二维码")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "取消更换" }));

    await waitFor(() => {
      expect(apiPostMock).toHaveBeenCalledWith("/api/admin/totp/rebind/cancel", {
        rebindId: "rebind-1",
      });
    });
    expect(onCloseMock).toHaveBeenCalled();
  });
});
