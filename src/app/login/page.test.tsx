// @vitest-environment jsdom

/**
 * 登录页 UX 行为测试
 * 覆盖：mock 短信（SMS_UNAVAILABLE）内联提示、密码过期兜底文案、协议未勾选内联提示、
 * 已登录访问 /login 的跳转（含 SSO 场景豁免）
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefreshUser = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: vi.fn(),
}));

vi.mock("@/hooks/useMounted", () => ({ useMounted: () => true }));
const { mockUseIsMobile } = vi.hoisted(() => ({
  mockUseIsMobile: vi.fn(() => false),
}));
vi.mock("@/hooks/useMediaQuery", () => ({ useIsMobile: mockUseIsMobile }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: vi.fn(),
}));

vi.mock("@/lib/api-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-client")>("@/lib/api-client");
  return { ...actual, apiPost: vi.fn() };
});

// PoW 人机验证求解器：测试中直接返回固定 token，不做真实哈希计算
vi.mock("@/lib/captcha-client", () => ({
  solveCaptcha: vi.fn().mockResolvedValue("test-captcha-token"),
}));

vi.mock("@/components/website/user-center/panels/SecurityPanel", () => ({
  SecurityPanel: () => <div>请修改临时密码</div>,
}));

import LoginPage from "./page";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { apiPost, ApiError } from "@/lib/api-client";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

const mockApiPost = apiPost as unknown as ReturnType<typeof vi.fn>;
const mockUseSearchParams = useSearchParams as unknown as ReturnType<typeof vi.fn>;
const mockUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

const SMS_UNAVAILABLE_HINT = "短信服务暂不可用，请使用密码登录或联系客服（service@nihplod.cn）";

function setupLoggedOut() {
  mockUseAuth.mockReturnValue({ user: null, isLoading: false, refreshUser: mockRefreshUser });
  mockUseSearchParams.mockReturnValue(new URLSearchParams(""));
}

/** 切换到验证码登录并填入手机号 */
function switchToCodeLogin() {
  fireEvent.click(screen.getByRole("button", { name: "验证码登录" }));
  fireEvent.change(screen.getByPlaceholderText("手机号"), { target: { value: "13800138000" } });
}

describe("LoginPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseIsMobile.mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => ({}) }));
    mockRefreshUser.mockResolvedValue(undefined);
    setupLoggedOut();
  });

  it("短信服务不可用（SMS_UNAVAILABLE）时内联显示明确提示且不进入倒计时", async () => {
    mockApiPost.mockRejectedValue(new ApiError("SMS_UNAVAILABLE", "短信服务暂不可用", 503));
    render(<LoginPage />);

    switchToCodeLogin();
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));

    // 内联字段错误（验证码框下方），不得谎称"已发送"，也不得开始重发倒计时
    expect(await screen.findByText(SMS_UNAVAILABLE_HINT)).toBeInTheDocument();
    expect(screen.queryByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "获取验证码" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^\d+s$/ })).not.toBeInTheDocument();
  });

  it("真实发码成功后提示已发送并开始 60s 倒计时", async () => {
    mockApiPost.mockResolvedValue({});
    render(<LoginPage />);

    switchToCodeLogin();
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));

    expect(await screen.findByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "60s" })).toBeInTheDocument();
  });

  it("手机号未注册时直接显示原因，不提示已发送也不进入倒计时", async () => {
    mockApiPost.mockRejectedValue(
      new ApiError("PHONE_NOT_REGISTERED", "该手机号未注册，请先完成注册", 404)
    );
    render(<LoginPage />);

    switchToCodeLogin();
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));

    expect(await screen.findByText("该手机号未注册，请先完成注册")).toBeInTheDocument();
    expect(screen.queryByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "获取验证码" })).toBeInTheDocument();
  });

  it("人机验证求解期间按钮原位显示「核验中…」并禁用", async () => {
    // 求解器挂起直到手动释放，才能观测到「核验中…」中间态
    let release!: (token: string) => void;
    const { solveCaptcha } = await import("@/lib/captcha-client");
    (solveCaptcha as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        })
    );
    mockApiPost.mockResolvedValue({});
    render(<LoginPage />);

    switchToCodeLogin();
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));

    expect(await screen.findByRole("button", { name: "核验中…" })).toBeDisabled();
    // 求解态按流程隔离：同屏的登录提交按钮不受影响
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();

    await act(async () => {
      release("token-1");
    });
    expect(await screen.findByRole("button", { name: "60s" })).toBeInTheDocument();
  });

  it("密码过期时切换到找回密码，并内联提示短信重置与客服兜底文案", async () => {
    mockApiPost.mockRejectedValue(new ApiError("PASSWORD_EXPIRED", "密码已过期", 403));
    const { rerender } = render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("手机号"), { target: { value: "13800138000" } });
    fireEvent.change(screen.getByPlaceholderText("密码"), { target: { value: "Passw0rd" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(document.getElementById("pc-login-form")!);

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/login?mode=reset");
    });
    // 模拟路由已切换到 reset 模式（mock 的 router.replace 不会真正改 URL）：
    // 错误说明经 pendingModePayload 在模式切换完成后落地为找回密码表单的内联错误
    mockUseSearchParams.mockReturnValue(new URLSearchParams("mode=reset"));
    rerender(<LoginPage />);
    expect(await screen.findByText(/service@nihplod\.cn 人工处理/)).toBeInTheDocument();
  });

  it("未勾选协议时除抖动动画外给出内联文字错误提示", async () => {
    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("手机号"), { target: { value: "13800138000" } });
    fireEvent.change(screen.getByPlaceholderText("密码"), { target: { value: "Passw0rd" } });
    fireEvent.submit(document.getElementById("pc-login-form")!);

    expect(await screen.findByText("请先阅读并同意《服务条款》和《隐私政策》")).toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
  });

  it("登录表单统一内联校验：空字段不弹原生提示并聚焦首个错误输入框", async () => {
    render(<LoginPage />);

    fireEvent.submit(document.getElementById("pc-login-form")!);

    expect(await screen.findByText("请输入正确的 11 位手机号")).toBeInTheDocument();
    expect(screen.getByText("请输入密码")).toBeInTheDocument();
    expect(screen.getByText("请先阅读并同意《服务条款》和《隐私政策》")).toBeInTheDocument();
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(document.getElementById("pc-login-phone")).toHaveFocus();
  });

  it("修改手机号会清空验证码并重置发码倒计时", async () => {
    mockApiPost.mockResolvedValue({});
    render(<LoginPage />);

    switchToCodeLogin();
    fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
    expect(await screen.findByRole("button", { name: "60s" })).toBeInTheDocument();
    expect(screen.getByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("验证码"), { target: { value: "123456" } });
    fireEvent.change(screen.getByPlaceholderText("手机号"), {
      target: { value: "13900139000" },
    });

    expect(screen.getByRole("button", { name: "获取验证码" })).toBeInTheDocument();
    expect(screen.queryByText(SMS_CODE_REQUEST_ACCEPTED_MESSAGE)).not.toBeInTheDocument();
    expect((screen.getByPlaceholderText("验证码") as HTMLInputElement).value).toBe("");
  });

  it("登录成功后淡入打勾成功态，最短展示后再跳转", async () => {
    mockApiPost.mockResolvedValue({});
    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("手机号"), { target: { value: "13800138000" } });
    fireEvent.change(screen.getByPlaceholderText("密码"), { target: { value: "Passw0rd" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(document.getElementById("pc-login-form")!);

    // 表单淡出 → 成功视图淡入（role=status 供读屏播报）
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("登录成功");
    // 最短展示期内尚未跳转
    expect(mockPush).not.toHaveBeenCalled();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/"), { timeout: 3000 });
  });

  it("临时密码登录后必须先修改密码，不能直接跳转", async () => {
    mockApiPost.mockResolvedValue({ user: { passwordChangeRequired: true } });
    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("手机号"), { target: { value: "13800138000" } });
    fireEvent.change(screen.getByPlaceholderText("密码"), { target: { value: "TempP@ssw0rd" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.submit(document.getElementById("pc-login-form")!);

    expect((await screen.findAllByText("请修改临时密码")).length).toBeGreaterThan(0);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("会话过期（expired=1）时在面板内嵌提示登录已过期", async () => {
    mockUseSearchParams.mockReturnValue(new URLSearchParams("expired=1"));
    render(<LoginPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("登录已过期，请重新登录");
  });

  it("已登录用户直接访问 /login（无 SSO 参数）时重定向到首页", async () => {
    mockUseAuth.mockReturnValue({
      user: { id: "u1", phone: "13800138000" },
      isLoading: false,
      refreshUser: mockRefreshUser,
    });
    render(<LoginPage />);

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/");
    });
  });

  it("已登录用户携带 SSO 授权参数访问 /login 时不重定向（豁免 reauth 流程）", async () => {
    mockUseAuth.mockReturnValue({
      user: { id: "u1", phone: "13800138000" },
      isLoading: false,
      refreshUser: mockRefreshUser,
    });
    // 用非 authorize 的 return_to + oauth_id 组合：若豁免失效，会 push("/account")（可观测）
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams("return_to=%2Faccount&oauth_id=abc123")
    );
    render(<LoginPage />);

    // 等待一个渲染周期，确认没有发生跳转
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "验证码登录" })).toBeInTheDocument();
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("consent 页完整展示高敏感 scope，且不混用读写权限", async () => {
    const oauthParams = new URLSearchParams({
      response_type: "code",
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid phone phone:write security:manage account:delete password:write",
      state: "a".repeat(32),
      code_challenge: "b".repeat(43),
      code_challenge_method: "S256",
    }).toString();
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    // 默认全部折叠，避免一次铺开大量权限说明
    const basicButton = await screen.findByRole("button", { name: /基础登录/ });
    const profileButton = screen.getByRole("button", { name: /账户资料与操作/ });
    const sensitiveButton = screen.getByRole("button", { name: /高敏感权限/ });
    expect(basicButton).toHaveAttribute("aria-expanded", "false");
    expect(profileButton).toHaveAttribute("aria-expanded", "false");
    expect(sensitiveButton).toHaveAttribute("aria-expanded", "false");
    // 折叠摘要仍可见，但明细列表未挂载
    expect(screen.getAllByText(/识别您的账号（用于登录）/).length).toBeGreaterThan(0);
    expect(document.getElementById("consent-scope-group-0")).toBeNull();
    expect(document.getElementById("consent-scope-group-1")).toBeNull();
    expect(document.getElementById("consent-scope-group-2")).toBeNull();

    fireEvent.click(basicButton);
    expect(basicButton).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("consent-scope-group-0")).not.toBeNull();
    expect(screen.getByText("识别您的账号（用于登录）")).toBeInTheDocument();

    // 单开模式：打开账户资料组时自动收起基础登录组
    fireEvent.click(profileButton);
    expect(basicButton).toHaveAttribute("aria-expanded", "false");
    expect(profileButton).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("consent-scope-group-0")).toBeNull();
    expect(document.getElementById("consent-scope-group-1")).not.toBeNull();
    expect(screen.getByText("读取脱敏手机号")).toBeInTheDocument();

    fireEvent.click(sensitiveButton);
    expect(profileButton).toHaveAttribute("aria-expanded", "false");
    expect(sensitiveButton).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("consent-scope-group-1")).toBeNull();
    expect(document.getElementById("consent-scope-group-2")).not.toBeNull();
    expect(screen.getByText(/查看安全记录/)).toBeInTheDocument();
    expect(screen.getByText(/通过短信验证换绑手机号/)).toBeInTheDocument();
    expect(screen.getByText(/申请或撤回账号注销/)).toBeInTheDocument();
    expect(screen.getByText(/修改、设置登录密码/)).toBeInTheDocument();

    fireEvent.click(sensitiveButton);
    expect(sensitiveButton).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("consent-scope-group-2")).toBeNull();
  });

  it("仅请求 openid 时仍展示基础登录权限", () => {
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid",
      state: "a".repeat(32),
    }).toString();
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    const basicButton = screen.getByRole("button", { name: /基础登录/ });
    expect(basicButton).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("consent-scope-group-0")).toBeNull();
    fireEvent.click(basicButton);
    expect(document.getElementById("consent-scope-group-0")).not.toBeNull();
    expect(screen.getByText("识别您的账号（用于登录）")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /高敏感权限/ })).not.toBeInTheDocument();
  });

  it("第三方登录（微信/抖音）按钮不对用户展示（留待后续拓展）", async () => {
    render(<LoginPage />);

    expect(screen.queryByRole("button", { name: /微信登录/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /抖音登录/ })).not.toBeInTheDocument();
  });

  it("授权页权限摘要使用短标签，折叠态不再展示截断长描述", async () => {
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile phone membership birthday profile:write phone:write security:manage account:delete password:write",
      state: "a".repeat(32),
    }).toString();
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", client_name: "测试应用", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    await screen.findByRole("button", { name: /账户资料与操作/ });
    expect(screen.getByText("识别您的账号（用于登录）")).toBeInTheDocument();
    expect(
      screen.getByText("昵称头像 · 手机号 · 会员积分 · 生日 · 修改资料")
    ).toBeInTheDocument();
    expect(
      screen.getByText("换绑手机号 · 安全管理 · 账号注销 · 修改密码")
    ).toBeInTheDocument();
    expect(screen.queryByText(/读取昵称、头像、性别及是否已设置密码、读取脱/)).not.toBeInTheDocument();
  });

  it("手机端授权页不重复展示顶部取消入口，只保留底部按钮", async () => {
    mockUseIsMobile.mockReturnValue(true);
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile",
      state: "a".repeat(32),
    }).toString();
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", client_name: "测试应用", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    const cancelButton = await screen.findByRole("button", { name: "取消授权" });
    expect(cancelButton).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "取消授权" })).toHaveLength(1);
    const approveButton = screen.getByRole("button", { name: "同意并继续" });
    expect(approveButton).toBeInTheDocument();
    // 按钮栏必须是内容区外层的直接子元素，才能被 flex-1 推到手机视口底部；
    // 若被包进 space-y-4 内容区，内容较短时下方会留下整块空白。
    const actionBar = approveButton.parentElement;
    expect(actionBar?.parentElement).toHaveClass("flex", "flex-1", "flex-col");
  });

  it("授权参数网络失败时可重新加载并恢复权限列表", async () => {
    let authorizeLoadAttempts = 0;
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile",
      state: "a".repeat(32),
    }).toString();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/oauth/authorize?oauth_id=")) {
          authorizeLoadAttempts += 1;
          if (authorizeLoadAttempts === 1) {
            return Promise.resolve({
              ok: false,
              status: 503,
              json: async () => {
                throw new Error("bad gateway");
              },
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { params: oauthParams } }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      })
    );
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({
        mode: "consent",
        client_name: "测试应用",
        oauth_id: "oauth-id-1",
        client_id: "client-1",
        redirect_uri: "https://app.example.com/callback",
        state: "a".repeat(32),
      })
    );
    render(<LoginPage />);

    expect(
      await screen.findByText("网络异常或服务暂时不可用，请检查网络后重试")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /基础登录/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("button", { name: /基础登录/ })).toBeInTheDocument();
    expect(authorizeLoadAttempts).toBe(2);
  });

  it("授权提交返回 401 时切换到重新登录态，避免停留在报错死胡同", async () => {
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile",
      state: "a".repeat(32),
    }).toString();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/oauth/authorize" && init?.method === "POST") {
          return Promise.resolve({
            ok: false,
            status: 401,
            headers: { get: () => null },
            json: async () => ({ error: "unauthorized", error_description: "请先登录" }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      })
    );
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", client_name: "测试应用", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    fireEvent.click(await screen.findByRole("button", { name: "同意并继续" }));
    expect(await screen.findByRole("button", { name: "重新登录" })).toBeInTheDocument();
    expect(screen.getByText("登录状态已过期，请重新登录后继续授权")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消并返回应用" })).toBeInTheDocument();
  });

  it("授权提交错误使用 role=alert 提示并恢复按钮可点击", async () => {
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile",
      state: "a".repeat(32),
    }).toString();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/oauth/authorize" && init?.method === "POST") {
          return Promise.resolve({
            ok: false,
            status: 500,
            headers: { get: () => null },
            json: async () => ({ error: "server_error" }),
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      })
    );
    mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ mode: "consent", client_name: "测试应用", oauth_params: oauthParams })
    );
    render(<LoginPage />);

    fireEvent.click(await screen.findByRole("button", { name: "同意并继续" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("服务器繁忙，请稍后重试");
    expect(screen.getByRole("button", { name: "同意并继续" })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "取消授权" })).not.toBeDisabled();
  });

  it("授权提交超时后提示可重试并恢复按钮状态", async () => {
    vi.useFakeTimers();
    try {
      const oauthParams = new URLSearchParams({
        client_id: "client-1",
        redirect_uri: "https://app.example.com/callback",
        scope: "openid profile",
        state: "a".repeat(32),
      }).toString();
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/oauth/authorize" && init?.method === "POST") {
            return new Promise((_resolve, reject) => {
              init.signal?.addEventListener("abort", () => {
                const error = new Error("Aborted");
                error.name = "AbortError";
                reject(error);
              });
            });
          }
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
        })
      );
      mockUseSearchParams.mockReturnValue(
        new URLSearchParams({ mode: "consent", client_name: "测试应用", oauth_params: oauthParams })
      );
      render(<LoginPage />);
      const approve = screen.getByRole("button", { name: "同意并继续" });
      fireEvent.click(approve);
      expect(screen.getByRole("button", { name: "处理中…" })).toBeDisabled();

      await act(async () => {
        vi.advanceTimersByTime(15_000);
        await Promise.resolve();
      });
      expect(screen.getByRole("alert")).toHaveTextContent("请求超时，请检查网络后重试");
      expect(screen.getByRole("button", { name: "同意并继续" })).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("切换账号后返回回到原授权页而不是直接取消授权", async () => {
    const oauthParams = new URLSearchParams({
      client_id: "client-1",
      redirect_uri: "https://app.example.com/callback",
      scope: "openid profile",
      state: "a".repeat(32),
    }).toString();
    const consentSearch = new URLSearchParams({
      mode: "consent",
      client_name: "测试应用",
      oauth_params: oauthParams,
    }).toString();
    window.history.replaceState({}, "", `/login?${consentSearch}`);
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn((input: RequestInfo | URL) => {
          if (String(input) === "/api/user/profile") {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                success: true,
                data: { user: { nickname: "小美", phone: "13800138000" } },
              }),
            });
          }
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
        })
      );
      mockUseSearchParams.mockReturnValue(new URLSearchParams(consentSearch));
      const first = render(<LoginPage />);

      fireEvent.click(await screen.findByRole("button", { name: "切换账号" }));
      await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
      const pushed = mockPush.mock.calls[0][0] as string;
      const pushedUrl = new URL(pushed, "http://localhost");
      expect(pushedUrl.searchParams.get("from_consent")).toBe("1");
      expect(pushedUrl.searchParams.get("return_to")).toContain("/api/oauth/authorize?");
      expect(pushedUrl.searchParams.get("consent_return_to")).toBe(`/login?${consentSearch}`);

      first.unmount();
      mockPush.mockClear();
      mockUseSearchParams.mockReturnValue(pushedUrl.searchParams);
      render(<LoginPage />);
      fireEvent.click(await screen.findByRole("button", { name: "返回授权页" }));
      await waitFor(() => expect(mockPush).toHaveBeenCalledWith(`/login?${consentSearch}`));
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });
});
