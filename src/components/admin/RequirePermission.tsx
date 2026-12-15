"use client";

/**
 * 管理员权限门禁组件
 *
 * 用于需要特定权限点的页面：无权限的管理员即使直接输入 URL，
 * 也显示"无权限"提示而不是渲染页面空壳（API 层已拦截，这里是 UI 层兜底）。
 * 权限数据来自 AdminSessionProvider，不会额外发起 /api/admin/me 请求。
 *
 * @example
 * ```tsx
 * export default function OAuthClientsPage() {
 *   return (
 *     <RequirePermission permission="sso:clients:read">
 *       <OAuthClientsContent />
 *     </RequirePermission>
 *   );
 * }
 * ```
 */
import { ReactNode } from "react";
import { WifiOff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useAdminSession } from "@/contexts/AdminSessionContext";
import type { AdminPermission } from "@/lib/admin-permissions";
import { AdminAccessDenied } from "./AdminAccessDenied";
import { AdminFullPageError } from "./AdminFullPageError";

interface RequirePermissionProps {
  /** 单一权限点 */
  permission?: AdminPermission;
  /** 任一权限点满足即可访问（与 permission 二选一） */
  permissions?: AdminPermission[];
  /** 需要同时满足的全部权限点（优先级高于 permissions） */
  allOfPermissions?: AdminPermission[];
  children: ReactNode;
}

export function RequirePermission({
  permission,
  permissions,
  allOfPermissions,
  children,
}: RequirePermissionProps) {
  const { can, loading, redirecting, error, refresh } = useAdminSession();
  const required = allOfPermissions?.length
    ? allOfPermissions
    : permissions?.length
      ? permissions
      : permission
        ? [permission]
        : [];
  const allowed = allOfPermissions?.length
    ? required.every((item) => can(item))
    : required.length === 0 || required.some((item) => can(item));

  if (loading || redirecting) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-2">
        <Spinner size="lg" />
        {redirecting && <p className="text-sm text-ink-muted">登录已过期，正在跳转...</p>}
      </div>
    );
  }

  if (error) {
    return (
      <AdminFullPageError
        icon={<WifiOff />}
        title="网络错误"
        description="无法验证管理员权限，请检查网络连接"
        actions={
          <Button variant="outline" onClick={refresh} leftIcon={<RefreshCw className="h-4 w-4" />}>
            重试
          </Button>
        }
      />
    );
  }

  if (!allowed) {
    return <AdminAccessDenied permissions={required} />;
  }

  return <>{children}</>;
}
