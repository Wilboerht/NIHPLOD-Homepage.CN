import { cookies } from "next/headers";
import type { ReactNode } from "react";
import AdminLayoutClient from "./AdminLayoutClient";

interface AdminLayoutProps {
  children: ReactNode;
}

/**
 * 后台管理布局（服务端）
 * 在这里读取侧栏折叠 cookie，首屏即输出正确宽度，避免客户端 hydration 后跳变。
 */
export default async function AdminLayout({ children }: AdminLayoutProps) {
  const cookieStore = await cookies();
  const initialSidebarCollapsed = cookieStore.get("admin_sidebar_collapsed")?.value === "true";

  return (
    <AdminLayoutClient initialSidebarCollapsed={initialSidebarCollapsed}>
      {children}
    </AdminLayoutClient>
  );
}
