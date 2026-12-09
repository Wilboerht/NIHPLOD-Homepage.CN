"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { usePathname, useSearchParams } from "next/navigation";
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

function readStoredListScroll(): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.sessionStorage.getItem(LIST_SCROLL_STORAGE_KEY);
    if (!raw) return 0;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function persistListScroll(value: number): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(LIST_SCROLL_STORAGE_KEY, String(Math.max(0, Math.round(value))));
  } catch {
    // 隐私模式等场景忽略
  }
}

export function JournalShell({ topics, children }: JournalShellProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryKey = searchParams.toString();
  const scrollRef = useRef<HTMLDivElement>(null);
  const listScrollTopRef = useRef(readStoredListScroll());
  const initialPathRef = useRef(pathname);
  const prevPathRef = useRef(pathname);
  const prevQueryRef = useRef(queryKey);
  const [backHref, setBackHref] = useState("/journal");
  const isDetail = pathname !== "/journal";
  const backLabel = backHref.startsWith("/journal/topics/") ? "返回专题" : "返回品牌动态";

  useEffect(() => {
    // 页面卸载/刷新前保存列表滚动位置，支持离开 /journal 后再回来恢复
    const persist = () => persistListScroll(listScrollTopRef.current);
    window.addEventListener("pagehide", persist);
    const frame = requestAnimationFrame(() => {
      const saved = listScrollTopRef.current;
      if (initialPathRef.current === "/journal" && saved > 0) {
        scrollRef.current?.scrollTo({ top: saved });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    const previousPath = prevPathRef.current;
    const previousQuery = prevQueryRef.current;
    const routeChanged = previousPath !== pathname || previousQuery !== queryKey;
    if (!routeChanged) return;

    const previousIsList = previousPath === "/journal";
    const previousIsTopic = previousPath.startsWith("/journal/topics/");
    const currentIsArticle = pathname !== "/journal" && !pathname.startsWith("/journal/topics/");

    // 离开列表时记住列表 URL（含分页）；从专题进入文章时记住专题
    if (previousIsList) {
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
      scrollFrame = requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ top: listScrollTopRef.current });
      });
    } else {
      if (paginating) {
        listScrollTopRef.current = 0;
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
  }, [pathname, queryKey]);

  return (
    <DrawerPageContainer>
      <div className="texture-overlay absolute inset-0" />

      <div className="relative z-10 flex h-full flex-col overflow-hidden">
        <div className="relative flex h-[88px] w-full shrink-0 items-center justify-center bg-brand-cream/95 px-6 lg:hidden">
          <div className="texture-overlay absolute inset-0 z-[-1]" />
          {isDetail && (
            <Link
              href={backHref}
              className="absolute left-4 flex h-10 items-center gap-0.5 text-[13px] font-light tracking-[0.04em] text-brand-charcoal/60 transition-colors active:text-brand-charcoal"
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
                className="object-contain"
                priority
              />
            </div>
          </Link>
        </div>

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
                className="object-contain"
                priority
              />
            </div>
          </Link>

          <div className="scrollbar-hide min-w-0 overflow-x-auto">
            <div className="flex w-max min-w-full items-center justify-center gap-3 whitespace-nowrap xl:gap-6">
              <Link
                href="/journal"
                aria-current={pathname === "/journal" ? "page" : undefined}
                className={cn(
                  "group relative py-1 text-[13px] font-light tracking-[0.08em] transition-all hover:opacity-80 xl:text-[15px] xl:tracking-[0.15em]",
                  pathname === "/journal" ? "text-brand-charcoal" : "text-brand-charcoal/60"
                )}
              >
                全部
                <span
                  className={cn(
                    "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                    pathname === "/journal" ? "w-full" : "w-0 group-hover:w-full"
                  )}
                />
              </Link>
              {topics.map((topic) => {
                const active = pathname === `/journal/topics/${topic.slug}`;
                return (
                  <Link
                    key={topic.slug}
                    href={`/journal/topics/${topic.slug}`}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group relative py-1 text-[13px] font-light tracking-[0.08em] transition-all hover:opacity-80 xl:text-[15px] xl:tracking-[0.15em]",
                      active ? "text-brand-charcoal" : "text-brand-charcoal/60"
                    )}
                  >
                    {topic.title}
                    <span
                      className={cn(
                        "absolute bottom-0 left-0 h-px bg-brand-primary transition-all duration-500",
                        active ? "w-full" : "w-0 group-hover:w-full"
                      )}
                    />
                  </Link>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end">
            {isDetail && (
              <Link
                href={backHref}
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
          <div className="mx-auto flex min-h-full w-full max-w-[1920px] flex-col px-6 pb-8 pt-6 lg:pl-[51px] lg:pr-10 xl:pl-[calc(8%_+_11px)] xl:pr-[8%]">
            {children}
          </div>
        </div>
      </div>
    </DrawerPageContainer>
  );
}
