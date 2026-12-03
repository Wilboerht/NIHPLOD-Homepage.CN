"use client";

import { useSyncExternalStore } from "react";

/**
 * 管理端主题开关：由 (admin)/layout 在 <html> 上挂载 .admin-theme。
 * 共享一个 MutationObserver，供 Modal / Toast 等 Portal 组件感知。
 */
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

const notify = () => {
  listeners.forEach((listener) => listener());
};

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  if (!observer && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(notify);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
};

const getSnapshot = () => document.documentElement.classList.contains("admin-theme");
const getServerSnapshot = () => false;

export function useAdminTheme(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
