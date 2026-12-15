"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet, getApiErrorMessage } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useLatestRequest } from "@/hooks/useLatestRequest";

interface UseAdminListQueryOptions {
  path: string;
  params: Record<string, string | number | undefined>;
  enabled?: boolean;
  /** 无法从错误中提取文案时的兜底提示 */
  fallbackErrorMessage?: string;
  /** 查询失败回调；错误文案同时通过 error 返回，便于内联展示。 */
  onError?: (message: string, error: unknown) => void;
}

interface AdminListRefreshOptions {
  /** 静默刷新：不切换 loading，失败时不更新 error/触发 onError。 */
  silent?: boolean;
  /** 本次刷新临时追加/覆盖的查询参数（如 refresh=1 强制绕过缓存）。 */
  query?: Record<string, string | number | undefined>;
}

/**
 * 管理端列表统一数据层：请求去重、竞态保护、abort、loading/error 四态。
 * 页面只负责维护筛选参数与渲染，不再各自实现 fetch/useEffect/错误分支。
 */
export function useAdminListQuery<T>({
  path,
  params,
  enabled = true,
  fallbackErrorMessage,
  onError,
}: UseAdminListQueryOptions) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const takeLatest = useLatestRequest();
  const abortRef = useRef<AbortController | null>(null);
  const onErrorRef = useRef(onError);
  const fallbackMessageRef = useRef(fallbackErrorMessage);
  const paramsKey = JSON.stringify(params);
  // 参数对象通常由页面内联创建；按序列化结果稳定引用，避免每次渲染重新请求。
  const stableParams = useMemo(
    () => JSON.parse(paramsKey) as Record<string, string | number | undefined>,
    [paramsKey]
  );

  useEffect(() => {
    onErrorRef.current = onError;
    fallbackMessageRef.current = fallbackErrorMessage;
  }, [onError, fallbackErrorMessage]);

  const refresh = useCallback(
    async (options: AdminListRefreshOptions = {}) => {
      const silent = options.silent === true;
      const isLatest = takeLatest();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      const requestParams = options.query ? { ...stableParams, ...options.query } : stableParams;
      try {
        const result = await apiGet<T>(path, requestParams, { signal: controller.signal });
        if (!isLatest()) return;
        setData(result);
        setError(null);
      } catch (err) {
        if (!isLatest() || controller.signal.aborted) return;
        if (silent) return;
        const message = getApiErrorMessage(
          err,
          fallbackMessageRef.current ?? "加载失败，请稍后重试"
        );
        setError(message);
        onErrorRef.current?.(message, err);
      } finally {
        if (isLatest() && !silent) setLoading(false);
      }
    },
    [path, stableParams, takeLatest]
  );

  useEffect(() => {
    if (!enabled) return;
    deferInEffect(refresh);
    return () => {
      abortRef.current?.abort();
      takeLatest();
    };
  }, [enabled, refresh, takeLatest]);

  return {
    data,
    loading: enabled ? loading : false,
    error,
    refresh,
    setData,
  };
}
