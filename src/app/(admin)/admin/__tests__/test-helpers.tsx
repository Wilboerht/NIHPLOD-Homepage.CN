import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { ToastProvider } from "@/components/ui/Toast";
import { ConfirmProvider } from "@/components/ui/ConfirmProvider";

/** 页面级测试统一提供 Toast + 主题化确认弹窗（离开确认） */
export function renderAdminPage(ui: ReactElement) {
  return render(
    <ToastProvider>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </ToastProvider>
  );
}
