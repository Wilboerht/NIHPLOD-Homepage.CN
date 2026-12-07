"use client";
import { Skeleton } from "@/components/ui/Skeleton";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ADMIN_SECTIONS,
  getVisibleSectionTabs,
  type AdminSectionKey,
  type AdminSectionTab,
} from "@/config/admin-sections";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { cn } from "@/lib/utils";

function isActive(tab: AdminSectionTab, pathname: string): boolean {
  return pathname === tab.href || pathname.startsWith(`${tab.href}/`);
}

/**
 * 只让最具体的页签高亮：
 * `/admin/subsites/ba/certificates` 不应同时命中父级 `/admin/subsites/ba`。
 */
function getActiveTabHref(tabs: AdminSectionTab[], pathname: string): string | undefined {
  return tabs
    .filter((tab) => isActive(tab, pathname))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
}

/**
 * 域中心页签：把低频域内页面收进二级页签。
 * - 权限过滤后只剩一个页签时不渲染，避免无意义的单页签
 * - 现有页面 URL 保持不变，页签仅负责切换
 */
export function AdminHubTabs({
  section,
  className,
}: {
  section: AdminSectionKey;
  className?: string;
}) {
  const pathname = usePathname();
  const { permissions, loading } = useAdminPermissions();
  const navRef = useRef<HTMLElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const tabs = useMemo(
    () => getVisibleSectionTabs(section, Array.from(permissions ?? [])),
    [permissions, section]
  );
  const activeHref = useMemo(() => getActiveTabHref(tabs, pathname), [pathname, tabs]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    const updateScrollHint = () => {
      const maxScroll = nav.scrollWidth - nav.clientWidth;
      setCanScrollLeft(nav.scrollLeft > 1);
      setCanScrollRight(maxScroll > 1 && nav.scrollLeft < maxScroll - 1);
    };

    const frame = window.requestAnimationFrame(updateScrollHint);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateScrollHint);
      observer.observe(nav);
    }
    window.addEventListener("resize", updateScrollHint);
    nav.addEventListener("scroll", updateScrollHint, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", updateScrollHint);
      nav.removeEventListener("scroll", updateScrollHint);
    };
  }, [loading, tabs]);

  if (loading) {
    return (
      <div
        aria-hidden="true"
        className={cn(
          "flex min-h-11 w-fit min-w-0 max-w-full items-center gap-1 self-start rounded-control bg-surface-muted p-1 max-sm:w-full max-sm:self-stretch sm:h-8 sm:min-h-0 sm:p-[3px]",
          className
        )}
      >
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton
            key={index}
            className="h-9 w-24 flex-none rounded-control bg-surface-active sm:h-full"
          />
        ))}
      </div>
    );
  }

  if (tabs.length < 2) return null;

  return (
    <div
      className={cn(
        "relative w-fit min-w-0 max-w-full self-start max-sm:w-full max-sm:self-stretch",
        className
      )}
    >
      <nav
        ref={navRef}
        aria-label={`${ADMIN_SECTIONS[section].title}分区`}
        className="scrollbar-hide flex min-h-11 min-w-0 max-w-full items-center gap-1 overflow-x-auto rounded-control bg-surface-muted p-1 sm:h-8 sm:min-h-0 sm:p-[3px]"
      >
        {tabs.map((tab) => {
          const active = tab.href === activeHref;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-9 items-center whitespace-nowrap rounded-control px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 max-sm:min-h-11 sm:h-full sm:min-h-0 sm:py-0",
                active
                  ? "bg-surface font-medium text-ink shadow-hairline"
                  : "text-ink-muted hover:bg-surface/70 hover:text-ink"
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      {canScrollLeft && (
        <span
          aria-hidden="true"
          data-testid="admin-hub-tabs-fade-left"
          className="pointer-events-none absolute inset-y-1 left-1 w-8 rounded-l-control bg-gradient-to-r from-surface-muted to-transparent"
        />
      )}
      {canScrollRight && (
        <span
          aria-hidden="true"
          data-testid="admin-hub-tabs-fade-right"
          className="pointer-events-none absolute inset-y-1 right-1 w-8 rounded-r-control bg-gradient-to-l from-surface-muted to-transparent"
        />
      )}
    </div>
  );
}
