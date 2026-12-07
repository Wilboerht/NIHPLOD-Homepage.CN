"use client";

import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "advisor:auto-refresh";

let fallbackPreference: boolean | null = null;
let storageAvailable: boolean | null = null;

const listeners = new Set<() => void>();

function readPreference(): boolean {
  if (typeof window === "undefined") return true;
  if (storageAvailable === false) return fallbackPreference ?? true;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    storageAvailable = true;
    fallbackPreference = stored === null ? true : stored !== "off";
    return fallbackPreference;
  } catch {
    storageAvailable = false;
    return fallbackPreference ?? true;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * 自动刷新偏好：SSR 默认开启，客户端读取 localStorage；
 * localStorage 不可用时退回进程内偏好，保证开关仍可在当前会话生效。
 */
export function useAutoRefreshPreference(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(subscribe, readPreference, () => true);

  const setEnabled = useCallback((next: boolean) => {
    fallbackPreference = next;
    if (storageAvailable !== false) {
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
        storageAvailable = true;
      } catch {
        storageAvailable = false;
      }
    }
    for (const listener of listeners) listener();
  }, []);

  return { enabled, setEnabled };
}
