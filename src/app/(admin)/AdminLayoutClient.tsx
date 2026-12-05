"use client";

import { ReactNode, Suspense, useEffect } from "react";
import { usePathname } from "next/navigation";
import { Tooltip } from "radix-ui";
import { AdminShell } from "@/components/admin";
import { AdminSessionProvider } from "@/contexts/AdminSessionContext";

interface AdminLayoutClientProps {
  children: ReactNode;
  /** 由服务端读取 cookie，首屏即输出正确的侧栏宽度 */
  initialSidebarCollapsed: boolean;
}

/**
 * 后台管理客户端壳：
 * - 挂载 `.admin-theme`
 * - 登录页走独立简洁布局
 * - 其他页面由 AdminSessionProvider + AdminShell 提供侧栏/顶栏/页面边距
 */
export default function AdminLayoutClient({
  children,
  initialSidebarCollapsed,
}: AdminLayoutClientProps) {
  const pathname = usePathname();

  // 仅管理端路由挂载中性 shadcn 主题；Portal（Modal/Toast/Tooltip）也继承，离开后移除
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("admin-theme");
    return () => root.classList.remove("admin-theme");
  }, []);

  // 登录页面使用独立的简洁布局
  // 搜索引擎屏蔽由 robots.txt 的 Disallow: /admin 统一负责
  if (pathname === "/admin-login" || pathname.startsWith("/admin-login/")) {
    return (
      <Suspense
        fallback={<div className="flex min-h-dvh items-center justify-center">加载中...</div>}
      >
        {children}
      </Suspense>
    );
  }

  return (
    <AdminSessionProvider>
      <Tooltip.Provider delayDuration={200}>
        <AdminShell initialCollapsed={initialSidebarCollapsed}>{children}</AdminShell>
      </Tooltip.Provider>
    </AdminSessionProvider>
  );
}
