"use client";

import Link, { useLinkStatus } from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, Suspense } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Globe,
  KeyRound,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ScanFace,
  X,
} from "lucide-react";
import {
  getBreadcrumbs,
  getVisibleNavGroups,
  isNavItemActive,
  type AdminNavCountKey,
} from "@/config/admin-nav";
import { getAdminRoleLabel } from "@/lib/admin-display";
import { ADMIN_SESSION_EXPIRED_EVENT, apiDelete, apiGet, apiPost } from "@/lib/api-client";
import { buildAdvisorAdminLink } from "@/lib/advisor-admin-link";
import { BA_URL, buildBaAdminLink } from "@/lib/ba-admin-link";
import { ADVISOR_URL } from "@/lib/diary-utils";
import { apiConsole } from "@/lib/logger";
import { hasDangerAlert } from "@/lib/system-alerts";
import { cn } from "@/lib/utils";
import { useAdminSession } from "@/contexts/AdminSessionContext";
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Dropdown, type DropdownEntry, type DropdownItem } from "@/components/ui/Dropdown";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useScrollLock } from "@/hooks/useScrollLock";
import { IconButton } from "./IconButton";
import { AdminTooltip } from "./AdminTooltip";
import { AdminFullPageError } from "./AdminFullPageError";
import { SystemAlertIndicator, type SystemAlert } from "./SystemAlertIndicator";

type NavCounts = Record<AdminNavCountKey, number>;

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "dev";

const EMPTY_NAV_COUNTS: NavCounts = {
  messages: 0,
  supportConversations: 0,
  baComplaints: 0,
  accountDeletions: 0,
  spentAdjustments: 0,
  pointRedemptions: 0,
  redemptionAfterSales: 0,
  applications: 0,
  approvals: 0,
  emailUnread: 0,
};

function buildSiteMenuItems(
  permissions: readonly string[] | undefined,
  onOpen?: () => void
): DropdownEntry[] {
  const openSite = (url: string) => {
    onOpen?.();
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const advisorRow: DropdownItem[] = [
    {
      label: (
        <span>
          测肤首页
          <span className="sr-only">（新窗口）</span>
        </span>
      ),
      icon: <ScanFace className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openSite(ADVISOR_URL),
    },
  ];

  if (permissions?.includes("advisor:access") || permissions?.includes("advisor:admin")) {
    advisorRow.push({
      label: (
        <span>
          管理端
          <span className="sr-only">（新窗口）</span>
        </span>
      ),
      icon: <ExternalLink className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openSite(buildAdvisorAdminLink("/admin")),
      className: "flex-none text-xs text-ink-muted",
    });
  }

  const baRow: DropdownItem[] = [
    {
      label: (
        <span>
          BA 首页
          <span className="sr-only">（新窗口）</span>
        </span>
      ),
      icon: <BadgeCheck className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openSite(BA_URL),
    },
  ];

  if (permissions?.includes("ba:access") || permissions?.includes("ba:admin")) {
    baRow.push({
      label: (
        <span>
          管理端
          <span className="sr-only">（新窗口）</span>
        </span>
      ),
      icon: <ExternalLink className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openSite(buildBaAdminLink("/workbench")),
      className: "flex-none text-xs text-ink-muted",
    });
  }

  return [
    {
      label: (
        <span>
          官网首页
          <span className="sr-only">（新窗口）</span>
        </span>
      ),
      icon: <Globe className="h-4 w-4" aria-hidden="true" />,
      onClick: () => openSite("/"),
    },
    { row: advisorRow },
    { row: baRow },
  ];
}

/**
 * 管理端壳：16rem 侧边栏（折叠 4rem）+ 移动端抽屉 + 统一页面边距
 * - 导航由 adminNavItems 配置驱动（分组 + 权限过滤），样式与间距对齐 Co-data 侧栏
 * - 菜单左右留白 1rem、分组上下 0.5rem，折叠图标列 2rem 居中
 * - 页面边距只由壳提供（移动端安全区 + 桌面 1.5rem + safe-area）
 * - 内容区与顶部栏铺满内容卡，宽度对齐 Co-data 的 SidebarInset
 */
export function AdminShell({
  children,
  initialCollapsed = false,
}: {
  children: ReactNode;
  initialCollapsed?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const { role, name, permissions, customized, loading, redirecting, error, refresh } =
    useAdminSession();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const toggleCollapsed = useCallback(() => {
    setCollapsed((value) => {
      const next = !value;
      document.cookie = `admin_sidebar_collapsed=${next}; path=/; max-age=${60 * 60 * 24 * 7}; samesite=lax`;
      return next;
    });
  }, []);

  // Ctrl/Cmd+B：与 Co-data 侧栏一致的折叠快捷键
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) {
        return;
      }
      event.preventDefault();
      toggleCollapsed();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [toggleCollapsed]);
  const [loggingOut, setLoggingOut] = useState(false);
  const [navCounts, setNavCounts] = useState<NavCounts>(EMPTY_NAV_COUNTS);
  const [systemAlerts, setSystemAlerts] = useState<SystemAlert[]>([]);
  const [dismissedAlertsCount, setDismissedAlertsCount] = useState(0);
  const [dismissedSelfCount, setDismissedSelfCount] = useState(0);
  const [dismissedGlobalCount, setDismissedGlobalCount] = useState(0);
  const [alertsUpdatedAt, setAlertsUpdatedAt] = useState<string | undefined>(undefined);
  const [dismissingAlerts, setDismissingAlerts] = useState(false);
  const [navCountsVersion, setNavCountsVersion] = useState(0);

  /** 忽略单个系统告警（按当前管理员隔离；计数继续增长时会重新出现）。 */
  const dismissSystemAlert = useCallback(
    async (alert: SystemAlert) => {
      if (dismissingAlerts) return;
      setDismissingAlerts(true);
      try {
        await apiPost("/api/admin/system-alerts/dismiss", { alertKey: alert.key });
        setSystemAlerts((prev) => prev.filter((item) => item.key !== alert.key));
        setDismissedAlertsCount((count) => count + 1);
        setDismissedSelfCount((count) => count + 1);
        toast.success(`已忽略「${alert.label}」告警`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "忽略告警失败");
      } finally {
        setDismissingAlerts(false);
      }
    },
    [dismissingAlerts, toast]
  );

  const dismissAllSystemAlerts = useCallback(async () => {
    if (dismissingAlerts || systemAlerts.length === 0) return;
    setDismissingAlerts(true);
    try {
      const alertCount = systemAlerts.length;
      await apiPost("/api/admin/system-alerts/dismiss", { all: true });
      setSystemAlerts([]);
      setDismissedAlertsCount((count) => count + alertCount);
      setDismissedSelfCount((count) => count + alertCount);
      toast.success("已忽略全部系统告警");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "忽略告警失败");
    } finally {
      setDismissingAlerts(false);
    }
  }, [dismissingAlerts, systemAlerts.length, toast]);

  /** 恢复全部已忽略的告警提醒（刷新 nav-counts 重新展示）。 */
  const restoreAllSystemAlerts = useCallback(async () => {
    if (dismissingAlerts) return;
    setDismissingAlerts(true);
    try {
      await apiDelete("/api/admin/system-alerts/dismiss?all=1");
      setDismissedAlertsCount((count) => Math.max(0, count - dismissedSelfCount));
      setDismissedSelfCount(0);
      setNavCountsVersion((version) => version + 1);
      toast.success("已恢复全部告警提醒");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "恢复告警提醒失败");
    } finally {
      setDismissingAlerts(false);
    }
  }, [dismissedSelfCount, dismissingAlerts, toast]);

  /** owner：全员忽略当前所有系统告警。 */
  const dismissAllSystemAlertsGlobally = useCallback(async () => {
    if (dismissingAlerts || systemAlerts.length === 0) return;
    setDismissingAlerts(true);
    try {
      const alertCount = systemAlerts.length;
      await apiPost("/api/admin/system-alerts/dismiss", { all: true, scope: "global" });
      setSystemAlerts([]);
      setDismissedAlertsCount((count) => count + alertCount);
      setDismissedGlobalCount((count) => count + alertCount);
      toast.success("已全员忽略全部系统告警");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "全员忽略失败");
    } finally {
      setDismissingAlerts(false);
    }
  }, [dismissingAlerts, systemAlerts.length, toast]);

  /** owner：恢复被“全员忽略”隐藏的告警提醒。 */
  const restoreGlobalAlerts = useCallback(async () => {
    if (dismissingAlerts) return;
    setDismissingAlerts(true);
    try {
      await apiDelete("/api/admin/system-alerts/dismiss?all=1&scope=global");
      setDismissedAlertsCount((count) => Math.max(0, count - dismissedGlobalCount));
      setDismissedGlobalCount(0);
      setNavCountsVersion((version) => version + 1);
      toast.success("已恢复全部告警的全员提醒");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "恢复全员提醒失败");
    } finally {
      setDismissingAlerts(false);
    }
  }, [dismissedGlobalCount, dismissingAlerts, toast]);
  const drawerTrapRef = useFocusTrap(drawerOpen);

  const permissionList = useMemo(
    () => (loading ? undefined : Array.from(permissions)),
    [loading, permissions]
  );

  // 路由变化时收起移动端抽屉（渲染期间调整状态，避免 effect 级联渲染）
  const [lastPathname, setLastPathname] = useState(pathname);
  if (lastPathname !== pathname) {
    setLastPathname(pathname);
    setDrawerOpen(false);
  }
  const mainRef = useRef<HTMLElement>(null);
  const initialPathRef = useRef(true);
  useEffect(() => {
    if (initialPathRef.current) {
      initialPathRef.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [pathname]);

  useEffect(() => {
    const crumbs = getBreadcrumbs(pathname);
    const title = crumbs[crumbs.length - 1]?.title ?? "管理面板";
    document.title = `${title} | 管理后台`;
  }, [pathname]);

  // 抽屉打开时锁定背景滚动
  useScrollLock(drawerOpen);

  // 移动端抽屉：Esc 关闭，符合弹层通用键盘习惯
  useEffect(() => {
    if (!drawerOpen) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [drawerOpen]);

  // 留言页读/删后同步侧边栏未读数，避免红点长期滞留
  useEffect(() => {
    const handler = (event: Event) => {
      const count = (event as CustomEvent<number>).detail;
      if (typeof count === "number") {
        setNavCounts((prev) => ({ ...prev, messages: count }));
      }
    };
    window.addEventListener("admin:messages-updated", handler);
    return () => window.removeEventListener("admin:messages-updated", handler);
  }, []);

  // 任意管理端请求返回 401 时统一跳转登录页
  useEffect(() => {
    const handler = () => {
      // 整页 replace：清空 Router Cache，避免后退回到已失效的管理页
      window.location.replace("/admin-login?reauth=1");
    };
    window.addEventListener(ADMIN_SESSION_EXPIRED_EVENT, handler);
    return () => window.removeEventListener(ADMIN_SESSION_EXPIRED_EVENT, handler);
  }, []);

  // 浏览器 BFCache 可能在登出/会话失效后直接恢复管理页旧 DOM。
  // pageshow.persisted 时强制整页重载，让 proxy 与服务端门禁重新校验会话。
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // 注销重试、消费审核等操作完成后，页面可通知侧边栏重新拉取待处理数量
  useEffect(() => {
    const refresh = () => setNavCountsVersion((v) => v + 1);
    window.addEventListener("admin:nav-counts-refresh", refresh);
    // 新简历/新兑换没有实时推送，低频轮询 + 回到页面时刷新作为兜底
    const timer = window.setInterval(() => {
      // 标签页隐藏时跳过轮询；focus/visibilitychange 监听仍会在用户回到页面时刷新
      if (document.visibilityState === "visible") refresh();
    }, 60_000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("admin:nav-counts-refresh", refresh);
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // 加载侧边栏待处理数量：只请求有对应权限的模块，避免必然 403
  useEffect(() => {
    if (!permissionList) return;
    const canReadAny =
      permissionList.includes("messages:read") ||
      permissionList.includes("ba:complaints:read") ||
      permissionList.includes("ba:complaints:write") ||
      permissionList.includes("ba:complaints:delete") ||
      permissionList.includes("ba:complaints:sensitive:read") ||
      permissionList.includes("users:read") ||
      permissionList.includes("users:security:write") ||
      permissionList.includes("spent:read") ||
      permissionList.includes("redemptions:read") ||
      permissionList.includes("redemptions:after-sales") ||
      permissionList.includes("applications:read") ||
      permissionList.includes("approvals:request") ||
      permissionList.includes("approvals:review") ||
      permissionList.includes("webhooks:read") ||
      permissionList.includes("cron:read") ||
      permissionList.includes("email:read");
    if (!canReadAny) return;

    let cancelled = false;
    apiGet<
      NavCounts & {
        systemAlerts?: SystemAlert[];
        systemAlertsDismissed?: number;
        systemAlertsDismissedSelf?: number;
        systemAlertsDismissedGlobal?: number;
        generatedAt?: string;
      }
    >("/api/admin/nav-counts")
      .then((data) => {
        if (cancelled) return;
        const {
          systemAlerts: alerts,
          systemAlertsDismissed,
          systemAlertsDismissedSelf,
          systemAlertsDismissedGlobal,
          generatedAt,
          ...counts
        } = data;
        setNavCounts({ ...EMPTY_NAV_COUNTS, ...counts });
        setSystemAlerts(Array.isArray(alerts) ? alerts : []);
        setDismissedAlertsCount(
          typeof systemAlertsDismissed === "number" ? systemAlertsDismissed : 0
        );
        setDismissedSelfCount(
          typeof systemAlertsDismissedSelf === "number" ? systemAlertsDismissedSelf : 0
        );
        setDismissedGlobalCount(
          typeof systemAlertsDismissedGlobal === "number" ? systemAlertsDismissedGlobal : 0
        );
        setAlertsUpdatedAt(typeof generatedAt === "string" ? generatedAt : undefined);
      })
      .catch((error) => {
        if (!cancelled) apiConsole.warn("侧边栏待处理数量加载失败:", error);
      });
    return () => {
      cancelled = true;
    };
  }, [loading, permissionList, navCountsVersion]);

  if (redirecting) {
    return (
      <div className="admin-theme flex min-h-dvh flex-col items-center justify-center gap-3 bg-surface">
        <Spinner size="lg" label="登录已过期，正在跳转" />
        <p className="text-sm text-ink-muted">登录已过期，正在跳转...</p>
      </div>
    );
  }

  // 会话加载失败时保留明确的重试入口，避免侧边栏权限为空导致导航全部消失。
  if (!loading && error) {
    return (
      <div className="admin-theme flex min-h-dvh flex-col items-center justify-center bg-surface px-6">
        <AdminFullPageError
          icon={<AlertTriangle />}
          title="后台会话加载失败"
          description="可能是网络异常或服务暂时不可用。请重试；若持续失败，请重新登录。"
          actions={
            <>
              <Button onClick={refresh}>重试</Button>
              <Button variant="outline" onClick={() => router.push("/admin-login?reauth=1")}>
                重新登录
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const handleLogout = async (allDevices = false) => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const result = await apiPost<{ message?: string; revocationFailed?: boolean }>(
        "/api/admin/logout",
        allDevices ? { allDevices: true } : undefined
      );
      if (result?.revocationFailed) {
        toast.error(result.message || "本地已登出，但服务端会话撤销未完成");
      }
      // 用 replace 做整页导航：避免登出后历史栈仍保留管理页，
      // 同时清空客户端 Router Cache 与组件内存状态。
      window.location.replace("/admin-login?reauth=1");
    } catch (error) {
      apiConsole.error("登出失败:", error);
      toast.error("退出登录失败，请重试");
      setLoggingOut(false);
    }
  };

  const openSecuritySettings = () => router.push("/admin/settings/totp");

  // 移动端顶栏标题：取面包屑最后一级
  const breadcrumbs = getBreadcrumbs(pathname);
  const pageTitle = breadcrumbs[breadcrumbs.length - 1]?.title ?? "管理面板";

  return (
    <div className="admin-theme flex min-h-dvh flex-col bg-surface lg:bg-surface-page lg:p-2">
      <a href="#admin-main" className="skip-link">
        跳到主内容
      </a>
      {/* 桌面端侧边栏 */}
      <aside
        id="admin-sidebar"
        className={cn(
          "fixed inset-y-0 left-0 z-nav hidden flex-col bg-surface-page transition-[width] duration-slow lg:flex lg:py-2",
          collapsed ? "w-16" : "w-64"
        )}
      >
        <button
          type="button"
          onClick={toggleCollapsed}
          tabIndex={-1}
          aria-hidden="true"
          title={collapsed ? "展开侧边栏" : "收起侧边栏"}
          className={cn(
            "absolute inset-y-0 -right-2 z-20 hidden w-4 bg-transparent after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:transition-colors hover:after:bg-line lg:block",
            collapsed ? "cursor-e-resize" : "cursor-w-resize"
          )}
        />
        <SidebarContent
          pathname={pathname}
          permissions={permissionList}
          navCounts={navCounts}
          systemAlerts={systemAlerts}
          alertsUpdatedAt={alertsUpdatedAt}
          onDismissAlert={(alert) => void dismissSystemAlert(alert)}
          onDismissAllAlerts={() => void dismissAllSystemAlerts()}
          onDismissAllGlobalAlerts={
            role === "owner" ? () => void dismissAllSystemAlertsGlobally() : undefined
          }
          onRestoreAllAlerts={() => void restoreAllSystemAlerts()}
          onRestoreAllGlobalAlerts={role === "owner" ? () => void restoreGlobalAlerts() : undefined}
          dismissedAlertsCount={dismissedAlertsCount}
          dismissedSelfCount={dismissedSelfCount}
          dismissedGlobalCount={dismissedGlobalCount}
          dismissingAlerts={dismissingAlerts}
          collapsed={collapsed}
          userName={name}
          userRole={role}
          userCustomized={customized}
          onSecuritySettings={openSecuritySettings}
          onLogout={() => void handleLogout(false)}
          onLogoutAll={() => void handleLogout(true)}
          loggingOut={loggingOut}
        />
      </aside>

      {/* 移动端顶栏（sticky：汉堡 + 当前页标题） */}
      <header
        inert={drawerOpen || undefined}
        aria-hidden={drawerOpen || undefined}
        className="sticky top-0 z-nav flex min-h-[calc(var(--admin-header-h)_+_env(safe-area-inset-top,0px))] items-center gap-3 border-b border-line bg-surface/80 px-4 pt-[env(safe-area-inset-top,0px)] backdrop-blur lg:hidden"
      >
        <IconButton label="打开导航菜单" onClick={() => setDrawerOpen(true)} className="-ml-2">
          <Menu className="h-5 w-5" />
        </IconButton>
        <span className="text-sm font-medium text-ink">{pageTitle}</span>
      </header>

      {/* 移动端抽屉 */}
      <div
        className={cn(
          "fixed inset-0 z-drawer-backdrop bg-black/40 transition-opacity duration-slow lg:hidden",
          drawerOpen ? "opacity-100" : "pointer-events-none opacity-0"
        )}
        onClick={() => setDrawerOpen(false)}
        aria-hidden="true"
      />
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-drawer flex w-72 flex-col border-r border-line bg-surface-page transition-[transform,visibility] duration-slow ease-in-out lg:hidden",
          drawerOpen ? "translate-x-0" : "invisible -translate-x-full"
        )}
      >
        <div
          ref={drawerTrapRef}
          role="dialog"
          aria-modal="true"
          aria-label="导航菜单"
          className="h-full w-full"
        >
          <SidebarContent
            pathname={pathname}
            permissions={permissionList}
            navCounts={navCounts}
            systemAlerts={systemAlerts}
            alertsUpdatedAt={alertsUpdatedAt}
            onDismissAlert={(alert) => void dismissSystemAlert(alert)}
            onDismissAllAlerts={() => void dismissAllSystemAlerts()}
            onDismissAllGlobalAlerts={
              role === "owner" ? () => void dismissAllSystemAlertsGlobally() : undefined
            }
            onRestoreAllAlerts={() => void restoreAllSystemAlerts()}
            onRestoreAllGlobalAlerts={
              role === "owner" ? () => void restoreGlobalAlerts() : undefined
            }
            dismissedAlertsCount={dismissedAlertsCount}
            dismissedSelfCount={dismissedSelfCount}
            dismissedGlobalCount={dismissedGlobalCount}
            dismissingAlerts={dismissingAlerts}
            onNavigate={() => setDrawerOpen(false)}
            onClose={() => setDrawerOpen(false)}
            userName={name}
            userRole={role}
            userCustomized={customized}
            onSecuritySettings={openSecuritySettings}
            onLogout={() => void handleLogout(false)}
            onLogoutAll={() => void handleLogout(true)}
            loggingOut={loggingOut}
          />
        </div>
      </aside>

      {/* 主内容区：页面边距只由壳提供 */}
      <main
        id="admin-main"
        ref={mainRef}
        tabIndex={-1}
        inert={drawerOpen || undefined}
        aria-hidden={drawerOpen || undefined}
        className={cn(
          "outline-none",
          "flex min-h-0 flex-1 flex-col px-4 pb-[calc(1.5rem_+_env(safe-area-inset-bottom,0px))] pt-6 transition-[margin] duration-slow sm:px-6",
          "lg:min-h-[calc(100dvh_-_1rem)] lg:rounded-card lg:bg-surface lg:px-0 lg:pb-0 lg:pt-0 lg:shadow-panel",
          collapsed ? "lg:ml-16" : "lg:ml-64"
        )}
      >
        <header className="sticky top-0 z-nav hidden h-[var(--admin-header-h)] shrink-0 border-b border-line bg-surface lg:block lg:rounded-t-card">
          <div className="flex h-full w-full items-center gap-3 px-8">
            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label={collapsed ? "展开侧边栏" : "折叠菜单"}
              aria-expanded={!collapsed}
              aria-controls="admin-sidebar"
              title={collapsed ? "展开侧边栏 · Ctrl+B" : "折叠侧边栏 · Ctrl+B"}
              className="-ml-2 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 focus-visible:ring-offset-2"
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
            <nav aria-label="面包屑" className="min-w-0 flex-1">
              <ol className="flex min-w-0 items-center gap-1.5 text-sm">
                {breadcrumbs.map((crumb, index) => {
                  const current = index === breadcrumbs.length - 1;
                  return (
                    <li
                      key={`${crumb.href}-${crumb.title}-${index}`}
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      {index > 0 && (
                        <ChevronRight
                          className="h-3.5 w-3.5 shrink-0 text-ink-faint"
                          aria-hidden="true"
                        />
                      )}
                      {current ? (
                        <span aria-current="page" className="truncate font-medium text-ink">
                          {crumb.title}
                        </span>
                      ) : (
                        <Link
                          href={crumb.href}
                          className="truncate text-ink-muted transition-colors hover:text-ink"
                        >
                          {crumb.title}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ol>
            </nav>

            <div className="-mr-2 ml-auto flex shrink-0 items-center gap-2">
              {systemAlerts.length > 0 && (
                <>
                  <SystemAlertIndicator
                    alerts={systemAlerts}
                    align="end"
                    showHistoryLink={permissions?.has("audit:read") ?? false}
                    updatedAt={alertsUpdatedAt}
                    onDismiss={(alert) => void dismissSystemAlert(alert)}
                    onDismissAll={() => void dismissAllSystemAlerts()}
                    onDismissAllGlobal={
                      role === "owner" ? () => void dismissAllSystemAlertsGlobally() : undefined
                    }
                    onRestoreAll={() => void restoreAllSystemAlerts()}
                    onRestoreAllGlobal={
                      role === "owner" ? () => void restoreGlobalAlerts() : undefined
                    }
                    dismissedCount={dismissedAlertsCount}
                    dismissedSelfCount={dismissedSelfCount}
                    dismissedGlobalCount={dismissedGlobalCount}
                    dismissing={dismissingAlerts}
                  />
                  <span aria-hidden="true" className="h-4 w-px bg-line" />
                </>
              )}
              <Dropdown
                align="end"
                menuClassName="w-64"
                menuAriaLabel="选择要查看的站点"
                triggerAriaLabel="查看站点"
                trigger={
                  <span className="flex h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-ink-muted transition-colors hover:bg-surface-subtle hover:text-ink">
                    <Globe className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden xl:inline">查看站点</span>
                    <ChevronDown className="h-4 w-4" aria-hidden="true" />
                  </span>
                }
                items={buildSiteMenuItems(permissionList)}
              />
            </div>
          </div>
        </header>

        <div className="w-full flex-1 lg:px-8 lg:py-8">
          <Suspense
            fallback={
              <div
                role="status"
                aria-label="页面加载中"
                className="flex min-h-[40vh] items-center justify-center"
              >
                <Spinner size="md" />
              </div>
            }
          >
            {children}
          </Suspense>
        </div>
      </main>
    </div>
  );
}

interface SidebarContentProps {
  pathname: string;
  /** 当前管理员有效权限（未加载完成时显示骨架） */
  permissions?: string[];
  navCounts?: NavCounts;
  systemAlerts?: SystemAlert[];
  alertsUpdatedAt?: string;
  onDismissAlert?: (alert: SystemAlert) => void;
  onDismissAllAlerts?: () => void;
  onDismissAllGlobalAlerts?: () => void;
  onRestoreAllAlerts?: () => void;
  onRestoreAllGlobalAlerts?: () => void;
  dismissedAlertsCount?: number;
  dismissedSelfCount?: number;
  dismissedGlobalCount?: number;
  dismissingAlerts?: boolean;
  /** 桌面端折叠为图标模式 */
  collapsed?: boolean;
  onNavigate?: () => void;
  onClose?: () => void;
  userName?: string;
  userRole?: string;
  userCustomized?: boolean;
  onSecuritySettings: () => void;
  onLogout: () => void;
  onLogoutAll: () => void;
  loggingOut: boolean;
}

function SidebarLinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();

  return (
    <span
      role={pending ? "status" : undefined}
      aria-label={pending ? "页面加载中" : undefined}
      className={cn("inline-flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center", className)}
    >
      <Spinner className={cn("h-3.5 w-3.5 text-current", pending ? "opacity-60" : "opacity-0")} />
    </span>
  );
}

function SidebarContent({
  pathname,
  permissions,
  navCounts = EMPTY_NAV_COUNTS,
  systemAlerts = [],
  alertsUpdatedAt,
  onDismissAlert,
  onDismissAllAlerts,
  onDismissAllGlobalAlerts,
  onRestoreAllAlerts,
  onRestoreAllGlobalAlerts,
  dismissedAlertsCount = 0,
  dismissedSelfCount = 0,
  dismissedGlobalCount = 0,
  dismissingAlerts = false,
  collapsed = false,
  onNavigate,
  onClose,
  userName,
  userRole,
  userCustomized = false,
  onSecuritySettings,
  onLogout,
  onLogoutAll,
  loggingOut,
}: SidebarContentProps) {
  const displayName = userName || "管理员";
  const roleLabel = userRole ? getAdminRoleLabel(userRole, userCustomized) : "管理员";
  const alertCount = systemAlerts.reduce((sum, alert) => sum + alert.count, 0);
  const alertDanger = hasDangerAlert(systemAlerts);
  const userLabel = `${displayName} · ${roleLabel}`;
  const initials = displayName.trim().slice(0, 1).toUpperCase() || "管";

  // 折叠态触发器只剩头像，菜单里补身份信息；展开态触发器已展示，避免重复
  const identityItem: DropdownItem = {
    divider: true,
    label: (
      <span className="flex items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-semibold text-brand-primary">
          {initials}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-ink">{displayName}</span>
          <span className="mt-0.5 block truncate text-xs text-ink-muted">{roleLabel}</span>
        </span>
      </span>
    ),
  };

  const itemCls =
    "flex min-h-11 items-center gap-2 rounded-md p-2 text-sm transition-colors duration-fast focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 lg:h-8 lg:min-h-0 lg:py-0";
  const activeCls = cn(itemCls, "bg-surface-muted font-medium text-ink");
  const inactiveCls = cn(itemCls, "text-ink hover:bg-surface-muted");
  const visibleGroups = permissions ? getVisibleNavGroups(permissions) : [];

  return (
    <div className="flex h-full flex-col">
      {/* 品牌区 */}
      <div
        className={cn(
          "flex h-[calc(var(--admin-header-h)_+_env(safe-area-inset-top,0px))] items-center pt-[env(safe-area-inset-top,0px)]",
          collapsed ? "justify-center px-1" : "justify-between px-4"
        )}
      >
        <Link
          href="/admin"
          onClick={onNavigate}
          aria-label={collapsed ? "NIHPLOD 控制中台，返回仪表盘" : undefined}
          title={collapsed ? "NIHPLOD 控制中台" : undefined}
          className={cn(
            "flex h-12 flex-1 items-center gap-2.5 rounded-md px-2 text-sm tracking-tight text-ink transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40",
            collapsed && "justify-center"
          )}
        >
          {collapsed ? (
            <Image src="/favicon.png" alt="" width={32} height={32} className="h-8 w-8" priority />
          ) : (
            <>
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                width={96}
                height={32}
                className="h-6 w-auto object-contain"
                priority
              />
              <span aria-hidden="true" className="h-4 w-px bg-line-strong" />
              <span className="whitespace-nowrap font-medium text-ink-secondary">控制中台</span>
            </>
          )}
        </Link>
        {onClose && (
          <IconButton label="关闭导航菜单" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        )}
      </div>

      {/* 导航（配置驱动 + 分组 + 权限过滤） */}
      <nav aria-label="管理后台导航" className="scrollbar-hide flex-1 overflow-y-auto px-4">
        {!permissions ? (
          // 权限加载中：显示骨架屏，避免权限菜单闪烁
          <div className="flex flex-col gap-0 py-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={`skeleton-${i}`}
                className={cn(
                  "flex items-center gap-2 rounded-control p-2",
                  collapsed && "justify-center"
                )}
              >
                <Skeleton className="h-4 w-4 flex-shrink-0" />
                {!collapsed && <Skeleton className="h-4 flex-1" />}
              </div>
            ))}
          </div>
        ) : (
          visibleGroups.map((group) => (
            <div key={group.label ?? "root"} className="flex flex-col gap-0 py-2">
              {group.label && !collapsed && (
                <p className="flex h-8 items-center px-2 text-xs font-medium text-ink-muted">
                  {group.label}
                </p>
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isNavItemActive(item, pathname);
                const countKeys = item.countKeys ?? (item.countKey ? [item.countKey] : []);
                // 仅对有权限的待办模块显示红点；0 时不显示
                const count =
                  countKeys.length > 0
                    ? countKeys.reduce((sum, key) => sum + (navCounts[key] ?? 0), 0)
                    : item.badge;
                const hasPending = typeof count === "number" && count > 0;
                const pendingTitle = hasPending ? `${item.title}（${count} 条待处理）` : item.title;

                const link = (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    aria-label={collapsed ? pendingTitle : undefined}
                    title={collapsed ? undefined : pendingTitle}
                    className={cn(
                      "relative",
                      active ? activeCls : inactiveCls,
                      collapsed && "justify-center px-2"
                    )}
                  >
                    <Icon className="h-4 w-4 flex-shrink-0" />
                    {!collapsed && <span className="min-w-0 flex-1 truncate">{item.title}</span>}
                    {!collapsed && hasPending && (
                      <span
                        className="ml-1.5 h-2 w-2 flex-shrink-0 rounded-full bg-status-danger-fg"
                        title={`${count} 条待处理`}
                        aria-label={`${count} 条待处理`}
                      />
                    )}
                    {!collapsed && <SidebarLinkPending className="ml-auto" />}
                    {collapsed && hasPending && (
                      <span
                        className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-status-danger-fg"
                        title={`${count} 条待处理`}
                        aria-label={`${count} 条待处理`}
                      />
                    )}
                  </Link>
                );
                return collapsed ? (
                  <AdminTooltip key={item.href} content={pendingTitle} side="right">
                    {link}
                  </AdminTooltip>
                ) : (
                  link
                );
              })}
            </div>
          ))
        )}
      </nav>

      {/* 底部：账号菜单 + 系统告警 + 折叠控制 */}
      <div className="px-4 pb-[calc(1rem_+_env(safe-area-inset-bottom,0px))] pt-2">
        {(userName || userRole) && (
          <Dropdown
            triggerClassName="group w-full"
            menuClassName="w-60"
            menuAriaLabel="账号菜单"
            side="top"
            align="start"
            triggerAriaLabel={loggingOut ? "正在退出登录" : userLabel}
            trigger={
              <span
                title={collapsed ? (loggingOut ? "正在退出登录" : userLabel) : undefined}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md text-left transition-colors hover:bg-surface-muted group-data-[state=open]:bg-surface-muted",
                  collapsed ? "h-8 justify-center p-0" : "p-2"
                )}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-semibold text-brand-primary">
                  {loggingOut && collapsed ? <Spinner size="sm" /> : initials}
                </span>
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {displayName}
                      </span>
                      <span className="block truncate text-xs text-ink-muted">{roleLabel}</span>
                    </span>
                    {loggingOut ? (
                      <Spinner className="h-4 w-4 shrink-0 text-ink-muted" />
                    ) : (
                      <ChevronUp
                        className="h-4 w-4 shrink-0 text-ink-muted transition-transform duration-fast group-data-[state=open]:rotate-180"
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
              </span>
            }
            items={[
              ...(collapsed ? [identityItem] : []),
              {
                label: "安全设置",
                icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
                onClick: () => {
                  onNavigate?.();
                  onSecuritySettings();
                },
              },
              { divider: true },
              {
                label: loggingOut ? "退出中..." : "退出所有设备",
                icon: <LogOut className="h-4 w-4" aria-hidden="true" />,
                danger: true,
                disabled: loggingOut,
                onClick: onLogoutAll,
              },
              {
                label: loggingOut ? "退出中..." : "退出登录",
                icon: loggingOut ? (
                  <Spinner className="h-4 w-4 text-current" />
                ) : (
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                ),
                danger: true,
                disabled: loggingOut,
                onClick: onLogout,
              },
            ]}
          />
        )}
        {systemAlerts.length > 0 && (
          <div className={cn("mt-1 lg:hidden", collapsed && "px-1")}>
            <SystemAlertIndicator
              alerts={systemAlerts}
              showLabel={!collapsed}
              showHistoryLink={permissions?.includes("audit:read") ?? false}
              updatedAt={alertsUpdatedAt}
              onDismiss={onDismissAlert}
              onDismissAll={onDismissAllAlerts}
              onDismissAllGlobal={onDismissAllGlobalAlerts}
              onRestoreAll={onRestoreAllAlerts}
              onRestoreAllGlobal={onRestoreAllGlobalAlerts}
              dismissedCount={dismissedAlertsCount}
              dismissedSelfCount={dismissedSelfCount}
              dismissedGlobalCount={dismissedGlobalCount}
              dismissing={dismissingAlerts}
            />
          </div>
        )}
        {collapsed ? (
          <AdminTooltip
            content={`系统${alertCount > 0 ? `告警 ${alertCount} 项` : "运行正常"} · v${APP_VERSION}`}
            side="right"
          >
            <span
              tabIndex={0}
              role="status"
              aria-label={`系统${alertCount > 0 ? `告警 ${alertCount} 项` : "运行正常"}，版本 ${APP_VERSION}`}
              className="mt-2 flex h-8 w-full items-center justify-center rounded-md outline-none hover:bg-surface-muted focus-visible:ring-3 focus-visible:ring-brand-primary/40"
            >
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  alertDanger
                    ? "bg-status-danger-fg"
                    : alertCount > 0
                      ? "bg-status-warning-fg"
                      : "bg-status-success-fg"
                )}
              />
            </span>
          </AdminTooltip>
        ) : (
          <div className="mt-2 rounded-control border border-line p-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-muted">系统</span>
              <span className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    alertDanger
                      ? "bg-status-danger-fg"
                      : alertCount > 0
                        ? "bg-status-warning-fg"
                        : "bg-status-success-fg"
                  )}
                  aria-hidden="true"
                />
                {alertCount > 0 ? `${alertCount} 项告警` : "运行正常"}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-ink-muted">
              <span className="font-mono">v{APP_VERSION}</span>
              <span>在线</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
