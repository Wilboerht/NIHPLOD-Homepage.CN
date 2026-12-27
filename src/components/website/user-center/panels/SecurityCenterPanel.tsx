"use client";

/**
 * 安全中心面板（共享）
 * 合并原三个安全类一级菜单（设备管理 / 授权管理 / 登录历史）为单一入口，
 * 内部以分段标签切换，复用原三个共享面板（embedded 模式：隐藏内置标题）。
 *
 * 分段状态保存在 AuthContext（securitySection），
 * 旧链接（/?account=devices 等）经 openUserCenter 归一化后直达对应分段。
 */
import { useAuth } from "@/contexts/AuthContext";
import { SECURITY_SECTIONS, type SecuritySection } from "@/lib/user-center-tab";
import { DevicesPanel } from "./DevicesPanel";
import { AuthorizationsPanel } from "./AuthorizationsPanel";
import { BindingsPanel } from "./BindingsPanel";
import { LoginHistoryPanel } from "./LoginHistoryPanel";
import { AccountDeletionPanel } from "./AccountDeletionPanel";
import { PANEL_HEADER_CLASS, PANEL_ROOT_CLASS, PANEL_TITLE_CLASS } from "../PanelShell";

const SECTION_LABELS: Record<SecuritySection, string> = {
  devices: "设备管理",
  authorizations: "授权管理",
  bindings: "账号绑定",
  history: "登录历史",
  deletion: "账号注销",
};

export function SecurityCenterPanel() {
  const { securitySection, setSecuritySection } = useAuth();

  return (
    <div className={PANEL_ROOT_CLASS} data-testid="panel-security">
      {/* 标题 - 移动端由弹窗全局 Header 管理 */}
      <div className={PANEL_HEADER_CLASS}>
        <h2 className={PANEL_TITLE_CLASS}>安全中心</h2>
      </div>

      {/* 分段标签 */}
      <div className="flex-shrink-0 overflow-x-auto px-6 pt-4 md:px-16">
        <div
          role="tablist"
          aria-label="安全中心分段"
          className="inline-flex w-max whitespace-nowrap rounded-full border border-stone-200 bg-white/40 p-1"
        >
          {SECURITY_SECTIONS.map((section) => (
            <button
              key={section}
              type="button"
              role="tab"
              aria-selected={securitySection === section}
              onClick={() => setSecuritySection(section)}
              className={`shrink-0 rounded-full px-3.5 py-2 text-xs transition-colors active:opacity-70 sm:px-4 ${
                securitySection === section
                  ? "bg-brand-primary/10 font-medium text-brand-primary"
                  : "text-stone-500 hover:text-stone-800"
              }`}
            >
              {SECTION_LABELS[section]}
            </button>
          ))}
        </div>
      </div>

      {/* 分段内容：滚动与内边距由各子面板自带（embedded 模式去标题去顶部留白） */}
      <div className="min-h-0 flex-1">
        {securitySection === "devices" && <DevicesPanel embedded />}
        {securitySection === "authorizations" && <AuthorizationsPanel embedded />}
        {securitySection === "bindings" && <BindingsPanel embedded />}
        {securitySection === "history" && <LoginHistoryPanel embedded />}
        {securitySection === "deletion" && <AccountDeletionPanel embedded />}
      </div>
    </div>
  );
}
