"use client";

import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useConfirmDialog } from "@/components/ui/ConfirmProvider";

/**
 * 未保存更改守卫
 *
 * - `beforeunload`：拦截刷新 / 关闭标签页（浏览器原生提示，行为不可自定义）
 * - `guard(action)`：站内导航动作（返回按钮等）dirty 时先弹主题化确认，确认后执行
 * - `confirmClose()`：异步确认，供 async 流程使用
 * - `guardClose(onConfirm)`：供 Modal 的 closeGuard 等同步守卫使用，dirty 时返回 false
 *   并弹窗，确认后执行 onConfirm
 */
export function useUnsavedChanges(isDirty: boolean, message = "当前修改尚未保存，确定要离开吗？") {
  const confirm = useConfirmDialog();
  const router = useRouter();

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  // 浏览器前进/后退守卫：压入一条同 URL 的历史记录，后退时先确认。
  useEffect(() => {
    if (!isDirty || typeof window === "undefined") return;
    const marker = { ...(window.history.state ?? {}), __unsavedGuard: true };
    window.history.pushState(marker, "", window.location.href);
    let navigatingAway = false;

    const handlePopState = () => {
      if (navigatingAway) return;
      void confirm({
        title: "离开当前页面？",
        description: message,
        confirmText: "放弃修改",
        type: "warning",
      }).then((ok) => {
        if (ok) {
          navigatingAway = true;
          window.history.back();
        } else {
          window.history.pushState(marker, "", window.location.href);
        }
      });
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [confirm, isDirty, message]);

  // 站内 Link（侧边栏、面包屑等）导航守卫：beforeunload 不会拦截 SPA 跳转。
  // 捕获阶段拦截，确认后走 router.push；外链与带 modifier 的点击交给浏览器。
  useEffect(() => {
    if (!isDirty) return;
    const handleLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as Element | null;
      const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      // 富文本编辑器内部链接用于编辑，不触发离开确认
      if (
        anchor.isContentEditable ||
        anchor.closest("[contenteditable]:not([contenteditable='false'])")
      ) {
        return;
      }
      if (anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
        return;
      }
      if (!href.startsWith("/") || href.startsWith("//")) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm({
        title: "离开当前页面？",
        description: message,
        confirmText: "放弃修改",
        type: "warning",
      }).then((ok) => {
        if (ok) router.push(href);
      });
    };
    document.addEventListener("click", handleLinkClick, true);
    return () => document.removeEventListener("click", handleLinkClick, true);
  }, [confirm, isDirty, message, router]);

  const guard = useCallback(
    <T>(action: () => T): T | undefined => {
      if (!isDirty) return action();
      void confirm({
        title: "离开当前页面？",
        description: message,
        confirmText: "放弃修改",
        type: "warning",
      }).then((ok) => {
        if (ok) action();
      });
      return undefined;
    },
    [confirm, isDirty, message]
  );

  const confirmClose = useCallback(async (): Promise<boolean> => {
    if (!isDirty) return true;
    return confirm({
      title: "放弃未保存的修改？",
      description: message,
      confirmText: "放弃修改",
      type: "warning",
    });
  }, [confirm, isDirty, message]);

  const guardClose = useCallback(
    (onConfirm: () => void): boolean => {
      if (!isDirty) return true;
      void confirm({
        title: "放弃未保存的修改？",
        description: message,
        confirmText: "放弃修改",
        type: "warning",
      }).then((ok) => {
        if (ok) onConfirm();
      });
      return false;
    },
    [confirm, isDirty, message]
  );

  return { guard, confirmClose, guardClose };
}
