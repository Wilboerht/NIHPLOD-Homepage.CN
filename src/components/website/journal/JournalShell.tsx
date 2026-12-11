"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Link } from "next-view-transitions";
import { ChevronLeft } from "lucide-react";
import { DrawerPageContainer } from "@/components/ui/DrawerPageContainer";
import { cn } from "@/lib/utils";

export interface JournalNavTopic {
  title: string;
  slug: string;
}

interface JournalShellProps {
  topics: JournalNavTopic[];
  children: ReactNode;
}

const LIST_SCROLL_STORAGE_KEY = "nihplod:journal:list-scroll-top";

function listScrollStorageKey(query: string): string {
  return `${LIST_SCROLL_STORAGE_KEY}:${query || "default"}`;
}

function readStoredListScroll(key: string): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return 0;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function persistListScroll(key: string, value: number): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(key, String(Math.max(0, Math.round(value))));
  } catch {
    // 隐私模式等场景忽略
  }
}

export function JournalShell({ topics, children }: JournalShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryKey = searchParams.toString();
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialPathRef = useRef(pathname);
  const initialListKey = pathname === "/journal" ? listScrollStorageKey(queryKey) : null;
  const listKeyRef = useRef<string | null>(initialListKey);
  const listScrollTopRef = useRef(initialListKey ? readStoredListScroll(initialListKey) : 0);
  const prevPathRef = useRef(pathname);
  const prevQueryRef = useRef(queryKey);
  const [backHref, setBackHref] = useState("/journal");
  const isDetail = pathname !== "/journal";
  const backLabel = backHref.startsWith("/journal/topics/") ? "返回专题" : "返回品牌动态";
  const navItems = [
    { title: "全部", href: "/journal", active: pathname === "/journal" },
    ...topics.map((topic) => ({
      title: topic.title,
      href: `/journal/topics/${topic.slug}`,
      active: pathname === `/journal/topics/${topic.slug}`,
    })),
  ];

  const restoreListScroll = useCallback((top: number): number => {
    let frame = 0;
    let attempts = 0;
    const tick = () => {
      const element = scrollRef.current;
      if (!element) return;
      element.scrollTo({ top });
      if (Math.abs(element.scrollTop - top) <= 2 || attempts >= 12) return;
      attempts += 1;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return frame;
  }, []);

  const handleBackClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    try {
      const referrer = document.referrer ? new URL(document.referrer) : null;
      if (
        referrer &&
        referrer.origin === window.location.origin &&
        referrer.pathname.startsWith("/journal")
      ) {
        router.back();
        return;
      }
    } catch {
      // referrer 解析失败时回退到记录的目标
    }
    router.push(backHref);
  };

  useEffect(() => {
    // 页面卸载/刷新前保存列表滚动位置，支持离开 /journal 后再回来恢复
    const persist = () => {
      if (listKeyRef.current) {
        persistListScroll(listKeyRef.current, listScrollTopRef.current);
      }
    };
    window.addEventListener("pagehide", persist);
    let frame = 0;
    const saved = listScrollTopRef.current;
    if (initialPathRef.current === "/journal" && saved > 0) {
      frame = restoreListScroll(saved);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [restoreListScroll]);

  useEffect(() => {
    const el = scrollRef.current;
    const previousPath = prevPathRef.current;
    const previousQuery = prevQueryRef.current;
    const routeChanged = previousPath !== pathname || previousQuery !== queryKey;
    if (!routeChanged) return;

    const previousIsList = previousPath === "/journal";
    const previousIsTopic = previousPath.startsWith("/journal/topics/");
    const currentIsArticle = pathname !== "/journal" && !pathname.startsWith("/journal/topics/");

    // 离开列表时记住列表 URL（含分页）与该页滚动位置；从专题进入文章时记住专题
    if (previousIsList) {
      const previousKey = listScrollStorageKey(previousQuery);
      listKeyRef.current = previousKey;
      persistListScroll(previousKey, listScrollTopRef.current);
      setBackHref(`/journal${previousQuery ? `?${previousQuery}` : ""}`);
    } else if (previousIsTopic && currentIsArticle) {
      setBackHref(`${previousPath}${previousQuery ? `?${previousQuery}` : ""}`);
    }

    prevPathRef.current = pathname;
    prevQueryRef.current = queryKey;

    const returningToList = previousPath !== "/journal" && pathname === "/journal";
    const paginating = previousPath === "/journal" && pathname === "/journal";
    let scrollFrame = 0;
    if (returningToList) {
      const key = listScrollStorageKey(queryKey);
      const saved = readStoredListScroll(key);
      listKeyRef.current = key;
      listScrollTopRef.current = saved;
      if (saved > 0) scrollFrame = restoreListScroll(saved);
    } else {
      if (paginating) {
        listScrollTopRef.current = 0;
        const key = listScrollStorageKey(queryKey);
        listKeyRef.current = key;
        persistListScroll(key, 0);
      }
      // 分页、列表/专题/文章切换默认回到顶部
      el?.scrollTo({ top: 0 });
    }

    let focusObserver: MutationObserver | null = null;
    const focusFrame = requestAnimationFrame(() => {
      const container = scrollRef.current;
      if (!container) return;

      const focusHeading = () => {
        const heading = container.querySelector<HTMLElement>("[data-journal-heading]");
        if (!heading) return false;
        heading.focus({ preventScroll: true });
        return true;
      };

      if (focusHeading()) return;
      if (typeof MutationObserver === "undefined") return;

      // 加载骨架屏替换为真实内容后再聚焦 H1
      focusObserver = new MutationObserver(() => {
        if (focusHeading()) focusObserver?.disconnect();
      });
      focusObserver.observe(container, { childList: true, subtree: true });
    });

    return () => {
      cancelAnimationFrame(scrollFrame);
      cancelAnimationFrame(focusFrame);
      focusObserver?.disconnect();
    };
  }, [pathname, queryKey, restoreListScroll]);

  return (
    <DrawerPageContainer>
      <div className="texture-overlay absolute inset-0" />

      <div className="relative z-10 flex h-full flex-col overflow-hidden">
        <div className="relative flex h-[88px] w-full shrink-0 items-center justify-center bg-brand-cream/95 px-6 lg:hidden">
          <div className="texture-overlay absolute inset-0 z-[-1]" />
          {isDetail && (
            <Link
              href={backHref}
              onClick={handleBackClick}
              className="absolute left-4 flex h-10 items-center gap-0.5 text-[13px] font-light tracking-[0.04em] text-brand-charcoal/75 transition-colors active:text-brand-charcoal"
              aria-label={backLabel}
            >
              <ChevronLeft size={16} strokeWidth={1.5} />
              返回
            </Link>
          )}
          <Link href="/" className="flex items-center justify-center">
            <div className="relative h-[28px] w-[100px]">
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                fill
                sizes="100px"
                className="object-contain"
                priority
              />
            </div>
          </Link>
        </div>

        {navItems.length > 1 && (
          <nav
            aria-label="品牌动态分类"
            className="scrollbar-hide relative flex h-11 shrink-0 items-center gap-6 overflow-x-auto border-b border-brand-charcoal/[0.05] px-6 lg:hidden"
          >
            {navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                className={cn(
                  "relative flex h-full shrink-0 items-center text-[12px] font-light tracking-[0.06em] transition-colors",
                  item.active ? "text-brand-charcoal" : "text-brand-charcoal/55"
                )}
              >
                {item.title}
                <span
                  className={cn(
                    "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                    item.active ? "w-full" : "w-0"
                  )}
                />
              </Link>
            ))}
          </nav>
        )}

        <nav
          aria-label="品牌动态导航"
          className="relative hidden h-[88px] shrink-0 grid-cols-[150px_1fr_150px] items-center border-b border-brand-charcoal/[0.05] px-10 lg:grid xl:px-[8%]"
        >
          <Link href="/">
            <div className="relative h-9 w-[150px] opacity-90 transition-opacity hover:opacity-70">
              <Image
                src="/images/NIHPLOD-logo.svg"
                alt="NIHPLOD"
                fill
                sizes="150px"
                className="object-contain"
                priority
              />
            </div>
          </Link>

          <div className="flex min-w-0 items-center justify-center">
            {navItems.length > 1 ? (
              <div className="scrollbar-hide min-w-0 overflow-x-auto">
                <div className="flex w-max min-w-full items-center justify-center gap-4 whitespace-nowrap xl:gap-7">
                  {navItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={item.active ? "page" : undefined}
                      className={cn(
                        "group relative py-1 text-[13px] font-light tracking-[0.08em] transition-all hover:opacity-80 xl:text-[15px] xl:tracking-[0.15em]",
                        item.active ? "text-brand-charcoal" : "text-brand-charcoal/60"
                      )}
                    >
                      {item.title}
                      <span
                        className={cn(
                          "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                          item.active ? "w-full" : "w-0 group-hover:w-full"
                        )}
                      />
                    </Link>
                  ))}
                </div>
              </div>
            ) : (
              <span className="py-1 text-[13px] font-light tracking-[0.08em] text-brand-charcoal xl:text-[15px] xl:tracking-[0.15em]">
                品牌动态
              </span>
            )}
          </div>

          <div className="flex justify-end">
            {isDetail && (
              <Link
                href={backHref}
                onClick={handleBackClick}
                className="group inline-flex items-center gap-1.5 py-1 text-[13px] font-light tracking-[0.08em] text-brand-charcoal transition-opacity hover:opacity-70 xl:text-[15px] xl:tracking-[0.12em]"
              >
                <ChevronLeft className="h-4 w-4" />
                {backLabel}
              </Link>
            )}
          </div>
        </nav>

        <div
          ref={scrollRef}
          onScroll={(event) => {
            if (pathname === "/journal") {
              listScrollTopRef.current = event.currentTarget.scrollTop;
            }
          }}
          className="scrollbar-hide min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto flex min-h-full w-full max-w-[1920px] flex-col px-6 pb-8 pt-6 lg:pl-[51px] lg:pr-10 lg:pt-10 xl:pl-[calc(8%_+_11px)] xl:pr-[8%]">
            {children}
          </div>
        </div>
      </div>
    </DrawerPageContainer>
  );
}
