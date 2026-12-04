"use client";

import { useCallback, useEffect, useState } from "react";
import { deferInEffect } from "@/hooks/deferInEffect";

/**
 * 列显隐持久化：每个列表使用独立 key，缺省值与新增列自动合并。
 * 读取放在 effect 中，避免 SSR/CSR 初次渲染不一致。
 */
export function usePersistentColumns(
  storageKey: string,
  defaults: Record<string, boolean>
): [Record<string, boolean>, (next: Record<string, boolean>) => void] {
  const [columns, setColumns] = useState<Record<string, boolean>>(defaults);

  useEffect(() => {
    deferInEffect(() => {
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return;
        const saved = JSON.parse(raw) as Record<string, boolean>;
        setColumns({ ...defaults, ...saved });
      } catch {
        // 忽略损坏的本地存储
      }
    });
    // defaults 由调用方模块级常量提供，这里只依赖 storageKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const update = useCallback(
    (next: Record<string, boolean>) => {
      setColumns(next);
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // localStorage 不可用时保持内存状态
      }
    },
    [storageKey]
  );

  return [columns, update];
}
