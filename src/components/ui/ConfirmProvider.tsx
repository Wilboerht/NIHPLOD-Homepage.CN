"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ConfirmDialog } from "./ConfirmDialog";

export interface ConfirmOptions {
  title?: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  type?: "info" | "warning" | "danger" | "success";
}

type ConfirmFn = (options?: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * 全局主题化确认弹窗：返回 Promise<boolean>，供离开守卫等非组件事件使用。
 * 需挂在 ToastProvider 内（ConfirmDialog 内部使用 useToast）。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<{
    options: ConfirmOptions;
    resolve: (value: boolean) => void;
  } | null>(null);

  const confirm = useCallback<ConfirmFn>((options = {}) => {
    return new Promise<boolean>((resolve) => {
      setPending((previous) => {
        previous?.resolve(false);
        return { options, resolve };
      });
    });
  }, []);

  const settle = (value: boolean) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  };

  const options = pending?.options ?? {};
  const contextValue = useMemo(() => confirm, [confirm]);

  return (
    <ConfirmContext.Provider value={contextValue}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        onClose={() => settle(false)}
        onConfirm={() => settle(true)}
        title={options.title ?? "确认操作"}
        description={options.description}
        type={options.type ?? "warning"}
        confirmText={options.confirmText ?? "确认"}
        cancelText={options.cancelText ?? "取消"}
      />
    </ConfirmContext.Provider>
  );
}

const fallbackConfirm: ConfirmFn = (options) =>
  Promise.resolve(
    typeof window !== "undefined" ? window.confirm(options?.description ?? "确认操作") : false
  );

export function useConfirmDialog(): ConfirmFn {
  const context = useContext(ConfirmContext);
  return context ?? fallbackConfirm;
}
