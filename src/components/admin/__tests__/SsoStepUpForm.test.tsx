// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SsoStepUpForm } from "../SsoStepUpForm";
import { apiPost } from "@/lib/api-client";

vi.mock("@/lib/api-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-client")>("@/lib/api-client");
  return { ...actual, apiPost: vi.fn() };
});

const mockApiPost = apiPost as unknown as ReturnType<typeof vi.fn>;
const props = {
  clientId: "ba",
  clientName: "BA 工作台",
  redirectUri: "https://example.com/callback",
  state: "a".repeat(43),
  action: "ba.certificates.issue",
  actionLabel: "核发证书",
  resourceId: "new",
};

describe("高风险操作二次验证", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("输入 6 位动态验证码后自动提交", async () => {
    mockApiPost.mockReturnValue(new Promise(() => {}));
    render(<SsoStepUpForm {...props} />);

    fireEvent.change(screen.getByRole("textbox", { name: "6 位身份验证器验证码" }), {
      target: { value: "123456" },
    });

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/api/admin/sso/step-up/ticket", {
        clientId: props.clientId,
        redirectUri: props.redirectUri,
        state: props.state,
        action: props.action,
        resourceId: props.resourceId,
        totpCode: "123456",
      });
    });
  });

  it("可切换备用码并校验最小长度", async () => {
    render(<SsoStepUpForm {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "使用备用码 / 恢复码" }));
    const input = screen.getByPlaceholderText("请输入备用码或恢复码");
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并继续" }));

    expect(await screen.findByText("请输入备用码或恢复码")).toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
  });
});
